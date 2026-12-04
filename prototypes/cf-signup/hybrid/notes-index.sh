#!/bin/bash
# The one table change the hybrid needs: a backup, then the notes index
# (entityType-markedAt-index: keys only, sparse, only MARK items carry
# markedAt). AWS CLI, no infrastructure as code. Rehearsed on the test copy:
#   hybrid/notes-index.sh CityUserTable-hybrid-test
# On the live table only with Boris's OK for that run, and the flag:
#   hybrid/notes-index.sh CityUserTable-prod-2024-09-21-1-restored-2024-10-8 --live
# Steps: 1. state (PITR, billing, caps, indexes); 2. an on-demand backup,
# waited on until AVAILABLE; 3. the index, with its reads capped like the
# table's and its writes at the table's cap; waited on until ACTIVE.
set -euo pipefail
T=${1:?table}
LIVE=CityUserTable-prod-2024-09-21-1-restored-2024-10-8
if [[ "$T" == "$LIVE" ]]; then [[ "${2:-}" == --live ]] || { echo "the live table: add --live (only with Boris's OK for this run)" >&2; exit 1; }
elif [[ "$T" != CityUserTable-hybrid-test ]]; then echo "only the test copy or the live table" >&2; exit 1; fi
export AWS_REGION=us-east-1 AWS_PAGER=""
INDEX=entityType-markedAt-index

echo "1. state"
aws dynamodb describe-continuous-backups --table-name "$T" --query 'ContinuousBackupsDescription.PointInTimeRecoveryDescription.{pitr:PointInTimeRecoveryStatus,earliest:EarliestRestorableDateTime}' --output json
aws dynamodb describe-table --table-name "$T" --query 'Table.{status:TableStatus,items:ItemCount,bytes:TableSizeBytes,billing:BillingModeSummary.BillingMode,caps:OnDemandThroughput,indexes:GlobalSecondaryIndexes[].[IndexName,IndexStatus]}' --output json
if aws dynamodb describe-table --table-name "$T" --query "Table.GlobalSecondaryIndexes[?IndexName=='$INDEX'].IndexName" --output text | grep -q "$INDEX"; then
  echo "$INDEX already exists: nothing to do"; exit 0
fi
MAXW=$(aws dynamodb describe-table --table-name "$T" --query 'Table.OnDemandThroughput.MaxWriteRequestUnits' --output text)
MAXR=$(aws dynamodb describe-table --table-name "$T" --query 'Table.OnDemandThroughput.MaxReadRequestUnits' --output text)
[[ "$MAXW" =~ ^[0-9]+$ && "$MAXR" =~ ^[0-9]+$ ]] || { echo "the table has no on-demand caps ($MAXR/$MAXW): stop and ask" >&2; exit 1; }

echo "2. backup"
if [[ "$T" == "$LIVE" ]]; then NAME=meethn-live-before-notes-index; else NAME=hybrid-test-before-notes-index; fi
NAME="$NAME-$(date -u +%Y-%m-%d-%H%M)"
ARN=$(aws dynamodb create-backup --table-name "$T" --backup-name "$NAME" --query BackupDetails.BackupArn --output text)
for i in $(seq 1 90); do
  S=$(aws dynamodb describe-backup --backup-arn "$ARN" --query BackupDescription.BackupDetails.BackupStatus --output text)
  [[ "$S" == AVAILABLE ]] && break
  sleep 5
done
aws dynamodb describe-backup --backup-arn "$ARN" --query 'BackupDescription.BackupDetails.{name:BackupName,status:BackupStatus,bytes:BackupSizeBytes,at:BackupCreationDateTime}' --output json
[[ "$S" == AVAILABLE ]] || { echo "backup not AVAILABLE after 7.5 min: stop" >&2; exit 1; }

echo "3. index (reads capped at $MAXR, writes at $MAXW)"
aws dynamodb update-table --table-name "$T" \
  --attribute-definitions AttributeName=entityType,AttributeType=S AttributeName=markedAt,AttributeType=N \
  --global-secondary-index-updates "[{\"Create\":{\"IndexName\":\"$INDEX\",\"KeySchema\":[{\"AttributeName\":\"entityType\",\"KeyType\":\"HASH\"},{\"AttributeName\":\"markedAt\",\"KeyType\":\"RANGE\"}],\"Projection\":{\"ProjectionType\":\"KEYS_ONLY\"},\"OnDemandThroughput\":{\"MaxReadRequestUnits\":$MAXR,\"MaxWriteRequestUnits\":$MAXW}}}]" \
  --query 'TableDescription.GlobalSecondaryIndexes[].[IndexName,IndexStatus]' --output text
for i in $(seq 1 360); do
  S=$(aws dynamodb describe-table --table-name "$T" --query "Table.GlobalSecondaryIndexes[?IndexName=='$INDEX'].IndexStatus" --output text)
  [[ "$S" == ACTIVE ]] && break
  sleep 5
done
aws dynamodb describe-table --table-name "$T" --query "Table.{status:TableStatus,caps:OnDemandThroughput,index:GlobalSecondaryIndexes[?IndexName=='$INDEX']|[0].{status:IndexStatus,items:ItemCount,caps:OnDemandThroughput,projection:Projection.ProjectionType}}" --output json
[[ "$S" == ACTIVE ]] || { echo "index not ACTIVE after 30 min: check by hand" >&2; exit 1; }
echo done
