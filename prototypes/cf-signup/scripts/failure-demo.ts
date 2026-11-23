// Shows a sign-up that fails halfway through its writes getting repaired,
// once by the cron job and once by the next sign-up.
//   wrangler dev --local --test-scheduled and scripts/mock.ts must run.

const WORKER = "http://127.0.0.1:8787";
const MOCK = "http://127.0.0.1:8788";
const post = async (url: string, body: unknown) => (await fetch(url, { method: "POST", body: JSON.stringify(body) })).json() as Promise<any>;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signUp(cityId: string, slug: string, extra: object = {}) {
  const username = `demo-${Date.now()}`;
  await post(`${MOCK}/__hn`, { username, about: `meet.hn/city/${cityId}/${slug}<p>Socials:<p>- github.com/${username}<p>---` });
  const since = Date.now();
  const res = await post(`${WORKER}/api/signup`, { username, cityId, ...extra });
  return { username, since, res };
}
const state = (cityId: string, username: string, since: number) => post(`${WORKER}/__check`, { cityId, username, since });
const show = (label: string, s: any) =>
  console.log(
    `${label.padEnd(34)} pages written ${s.pagesWrittenSince}/${s.pages}, own page shows the user: ${s.cityPageShowsUser}, ` +
      `map count ${s.mapCount} vs database ${s.dbCount}, marks left ${s.marks}`,
  );

console.log("A. Germany sign-up (75 pages), the 31st R2 write fails; the cron job repairs it");
let a = await signUp("R51477", "Germany", { failAfterWrites: 30 });
console.log("   sign-up answer:", JSON.stringify(a.res).slice(0, 120));
show("   after the failure:", await state("R51477", a.username, a.since));
const cron = await fetch(`${WORKER}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent("* * * * *")}`);
console.log("   cron triggered:", cron.status);
await wait(1500);
show("   after the cron job:", await state("R51477", a.username, a.since));

console.log("\nB. Berlin sign-up, the 2nd R2 write fails; the next sign-up (Bengaluru) repairs it");
const b = await signUp("R62422", "Berlin", { failAfterWrites: 1 });
console.log("   sign-up answer:", JSON.stringify(b.res).slice(0, 120));
show("   after the failure:", await state("R62422", b.username, b.since));
const next = await signUp("R7902476", "Bengaluru", { repairAfterMs: 0 }); // marks count as old at once, for the demo
console.log("   next sign-up repaired first:", JSON.stringify(next.res.repaired), "then its own calls:", JSON.stringify(next.res.calls));
show("   after the next sign-up:", await state("R62422", b.username, b.since));
