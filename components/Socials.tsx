import Image from "next/image";
// Per-function imports: the package root pulls all of validator into the client.
import isEmail from "validator/lib/isEmail";
import isFQDN from "validator/lib/isFQDN";
import isURL from "validator/lib/isURL";

import { ClientUser, SafeUrl } from "@/app/_db/schema";
import { CopyToClipboardBtn } from "@/components/CopyToClipboardBtn";

import atHnLogoSrc from "@/public/at.hn.png";
import calComLogoSrc from "@/public/cal.com-twitter-pp.jpg";

export type Social = (typeof supportedSocials)[number];

export const Socials = ({
  socials,
}: {
  socials: Exclude<ClientUser["socials"], undefined>;
}) => {
  return (
    <ul className="flex flex-wrap items-center gap-1.5">
      {socials.map(({ name, url, value, logo, type }) => {
        const _value = type === "prefix" ? getBareValue(name, value) : value;
        return url ? (
          <li key={url.href} className="grayscale hover:grayscale-0">
            <a href={url.href} rel="ugc nofollow" target="_blank">
              {logo}
            </a>
          </li>
        ) : _value ? (
          <li key={value} className="grayscale hover:grayscale-0">
            <CopyToClipboardBtn
              text={_value}
              confirmationText={
                <p>
                  <span className="font-semibold">{_value}</span> copied!
                </p>
              }
            >
              {logo}
            </CopyToClipboardBtn>
          </li>
        ) : null;
      })}
    </ul>
  );
};

export function parseSocials(
  about: string,
): (Social & { url?: SafeUrl; value: string })[] | undefined {
  const matchedSocials = about.match(
    /Socials:(\n|<p>)([\s\S]*?)(?=<p>Interests|\n?---)/,
  );

  if (!matchedSocials) return;

  const maybeSocials = matchedSocials[0]
    .split(/\n|<p>/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2));

  const parsedSocials: ClientUser["socials"] = [];
  maybeSocialsLoop: for (const line of maybeSocials) {
    // An address (XMPP, Matrix): never a link, so never read as one ("xmpp:
    // alice@github.com" is not a GitHub link). Shown as text, if valid.
    const address = parsePrefixedValue(line);
    if (address && "address" in address[1]) {
      const [bare, social] = address;
      if (social.address(bare))
        parsedSocials.push({ ...social, value: social.prefix + bare });
      continue;
    }
    // A link typed with its scheme ("https://github.com/alice") reads as
    // without it; such a line used to be dropped (no link starts so).
    const maybeSocial = line.replace(SCHEME, "");
    for (const social of supportedSocials) {
      if (social.type === "regular" || social.type === "at.hn") {
        const safeUrl = parseSafeUrl("https://" + maybeSocial);
        if (!safeUrl) continue;
        const supportedSocial = parseSocialFromUrl(safeUrl);
        if (!supportedSocial) continue;
        parsedSocials.push(
          repairedLink(supportedSocial, maybeSocial) ?? {
            ...supportedSocial,
            url: safeUrl,
            value: maybeSocial,
          },
        );
        continue maybeSocialsLoop;
      } else if (social.type === "email") {
        if (isEmail(maybeSocial, { require_tld: true })) {
          parsedSocials.push({ ...social, value: maybeSocial });
          continue maybeSocialsLoop;
        }
      } else if (social.type === "prefix") {
        const prefixedValue = parsePrefixedValue(maybeSocial);
        if (prefixedValue) {
          const [prefixed, social] = prefixedValue;
          if (social.name === "Discord") {
            parsedSocials.push({ ...social, value: social.prefix + prefixed });
            continue maybeSocialsLoop;
          }
          // "mastodon:https://…" (a pasted link) reads as "mastodon:…".
          const value = prefixed.replace(SCHEME, "");
          const safeUrl = parseSafeUrl("https://" + value);
          if (!safeUrl) continue;
          parsedSocials.push({
            ...social,
            value: social.prefix + value,
            url: safeUrl,
          });
          continue maybeSocialsLoop;
        }
      } else {
        const safeUrl = parseSafeUrl("https://" + maybeSocial);
        if (safeUrl === undefined) continue;
        parsedSocials.push({
          ...social,
          value: safeUrl.href.replace("https://", "").replace(/\/$/, ""), // trims trailing slash
          url: safeUrl,
        });
        continue maybeSocialsLoop;
      }
    }
  }
  return parsedSocials;
}

function parseSafeUrl(url: string): SafeUrl | undefined {
  try {
    // Try parsing the matched URL
    const parsedUrl = new URL(url);

    // Check against length limits
    if (parsedUrl.href.length > 250) return;

    // Validate URL
    // Using validator
    if (!isURL(parsedUrl.href, { require_tld: true })) return;
    // And then a regex from DOMPurify: https://github.com/cure53/DOMPurify/issues/536#issuecomment-833539394
    // ...as validator do not check for XSS anymore: https://github.com/validatorjs/validator.js?tab=readme-ov-file#xss-sanitization
    // keeping only http/s
    const IS_ALLOWED_URI =
      /^(?:(?:https?):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;
    if (!IS_ALLOWED_URI.test(parsedUrl.href)) return;

    return Object.defineProperty(parsedUrl as SafeUrl, SafeUrl, {
      value: true,
    });
  } catch (e) {
    if (e instanceof TypeError && e.message === "Invalid URL") return;
    console.log(e);
  }
}

function parseSocialFromUrl(url: SafeUrl) {
  for (const social of supportedSocials) {
    if (social.type !== "regular" && social.type !== "at.hn") continue;

    const hostname =
      social.type === "at.hn"
        ? url.hostname.split(".").slice(1).join(".")
        : url.hostname;
    // Can I get rid of the assertion?
    if ((social.allowedDomains as string[]).includes(hostname)) return social;
  }
}

/**
 * Saved value being what's stored in local storage and in
 * HN user about section
 */
export function getSavedValue(name: Social["name"], typed?: string) {
  if (typed === undefined) return;
  const social = supportedSocials.find((s) => s.name === name);
  if (social === undefined) return;
  const bareValue = toBareValue(social, typed);
  if (social.type === "regular") {
    if ("rootUrl" in social)
      return social.name === "Google Scholar"
        ? `${social.rootUrl}${bareValue}`
        : `${social.rootUrl}/${bareValue}`;
    return `${social.allowedDomains[0]}/${bareValue}`;
  } else if (social.type === "at.hn") {
    return bareValue;
  } else if (social.type === "prefix") {
    return `${social.prefix}${bareValue}`;
  } else return bareValue;
}

/**
 * Bare value being what's typed in the social inputs by the user.
 */
export function getBareValue(name: Social["name"], savedValue?: string) {
  if (savedValue === undefined) return;
  const social = supportedSocials.find((s) => s.name === name);
  if (social === undefined) return;
  if (social.type === "regular") {
    if ("rootUrl" in social)
      return social.name === "Google Scholar"
        ? savedValue.replace(`${social.rootUrl}`, "")
        : savedValue.replace(`${social.rootUrl}/`, "");
    return savedValue.replace(`${social.allowedDomains[0]}/`, "");
  } else if (social.type === "at.hn") {
    return savedValue;
  } else if (social.type === "prefix") {
    return savedValue.replace(`${social.prefix}`, "");
  } else return savedValue;
}

const SCHEME = /^https?:\/\/?/i; // one slash: a link a browser or HN folded
// A scheme being typed ("http:/") is kept until something follows it.
const TYPED_SCHEME = /^https?:\/\/(?=[^/])/i;

// What a link to a profile starts with, before the part people type in the
// form: "linkedin.com/in/", for each of the social's domains ("www." or not).
function linkPrefixes(social: RegularSocial): string[] {
  if (!social.rootUrl) return social.allowedDomains.map((d) => `${d}/`);
  const slash = social.rootUrl.indexOf("/");
  const path = social.rootUrl.slice(slash); // "/in", "/citations?user="
  const end = social.rootUrl.endsWith("=") ? "" : "/";
  const domains = new Set([social.rootUrl.slice(0, slash), ...social.allowedDomains]);
  return [...domains].map((d) => `${d}${path}${end}`);
}

// The rest of a link to the social's profile, without its scheme and prefix
// ("https://www.linkedin.com/in/alice" → "alice"); undefined if it isn't one.
function afterLinkPrefix(social: RegularSocial, value: string) {
  let v = value.replace(SCHEME, "");
  // Another address of the same profile (pl.linkedin.com, m.youtube.com):
  // read as the social's own domain.
  const host = v.split("/", 1)[0]!;
  if (social.otherHosts?.test(host)) v = social.allowedDomains[0] + v.slice(host.length);
  const lower = v.toLowerCase();
  const prefix = linkPrefixes(social).find((p) => lower.startsWith(p.toLowerCase()));
  return prefix === undefined ? undefined : v.slice(prefix.length);
}

/**
 * The bare value from what people type or paste in a social's input: a pasted
 * link to their profile ("https://www.linkedin.com/in/alice/") becomes what
 * the input asks for ("alice"), so it isn't put after the social's own link
 * ("linkedin.com/in/https://…"). Anything else is kept as typed.
 */
export function toBareValue(social: Social, typed: string): string {
  if (social.type === "regular") {
    let bare = typed;
    for (let rest; (rest = afterLinkPrefix(social, bare)) !== undefined; )
      bare = rest; // a link pasted after a link, too
    return bare === typed ? typed : bare.replace(/\/+$/, "");
  }
  if (social.type === "genericLink") return typed.replace(TYPED_SCHEME, "");
  if (social.type === "prefix") {
    if (social.name === "Mastodon") return typed.replace(TYPED_SCHEME, "");
    if (social.name === "XMPP") return typed.replace(/^xmpp:/i, "");
    if (social.name === "Matrix")
      return typed.replace(/^(?:https?:\/\/)?matrix\.to\/#\//i, "");
  }
  return typed;
}

// A link saved with a pasted link after the social's own
// ("linkedin.com/in/https://www.linkedin.com/in/alice"), as the form saved
// pasted links before toBareValue: the link it meant. Undefined for any other
// value, which is kept exactly as it is.
function repairedLink(
  social: RegularSocial | AtHn,
  value: string,
): (Social & { url: SafeUrl; value: string }) | undefined {
  if (social.type !== "regular") return;
  const rest = afterLinkPrefix(social, value);
  if (rest === undefined || afterLinkPrefix(social, rest) === undefined) return;
  const bare = toBareValue(social as Social, value);
  if (bare === "") return;
  const saved = getSavedValue(social.name as Social["name"], bare)!;
  const url = parseSafeUrl("https://" + saved);
  if (!url || parseSocialFromUrl(url)?.name !== social.name) return;
  return { ...(social as Social), url, value: saved };
}

/**
 * A social as stored at sign-up ({name, value, url}), with a doubled link
 * repaired (see repairedLink); anything else as it is. The city pages render
 * stored socials, so a page heals when it is rendered again.
 */
export function repairStoredSocial<
  T extends { name: string; value: string; url?: string },
>(stored: T): T {
  const social = supportedSocials.find((s) => s.name === stored.name);
  if (social?.type !== "regular") return stored;
  const fixed = repairedLink(social, stored.value);
  return fixed ? { ...stored, value: fixed.value, url: fixed.url.href } : stored;
}

// An XMPP address (JID) as people share it: local@domain, no resource.
// Letters, digits and marks of any script, but no spaces, quotes, angle
// brackets, slashes or invisible characters (direction overrides, zero-width).
const isXmppAddress = (v: string) => {
  const m = v.match(/^([\p{L}\p{M}\p{N}._+\-]{1,64})@([^@]{1,253})$/u);
  return !!m && isDomain(m[2]!, true);
};

// A Matrix user ID: @localpart:server, the server a domain with an optional
// port (https://spec.matrix.org/latest/appendices/#user-identifiers).
const isMatrixAddress = (v: string) => {
  if (v.length > 255) return false;
  const m = v.match(/^@([a-zA-Z0-9._=\-/+]{1,255}):([^:]{1,253})(?::(\d{1,5}))?$/);
  if (!m || !isDomain(m[2]!, false)) return false;
  return m[3] === undefined || (+m[3] >= 1 && +m[3] <= 65535);
};

const isDomain = (d: string, unicode: boolean) =>
  (unicode ? /^[\p{L}\p{M}\p{N}.\-]+$/u : /^[a-zA-Z0-9.\-]+$/).test(d) &&
  isFQDN(d, { require_tld: true, allow_underscores: false });

function parsePrefixedValue(value: string) {
  const prefixBasedSocials = supportedSocials.filter((s) => "prefix" in s);
  for (const social of prefixBasedSocials) {
    if (value.startsWith(social.prefix))
      return [value.replace(social.prefix, ""), social] as const;
  }
}

export const supportedSocials = [
  {
    type: "at.hn",
    name: "at.hn",
    allowedDomains: ["at.hn"],
    logo: (
      <>
        <Image src={atHnLogoSrc} alt="at.hn" className="h-5 w-5 shrink-0" />
      </>
    ),
  },
  {
    type: "regular",
    name: "Bluesky",
    idReadableName: "username",
    rootUrl: "bsky.app/profile",
    exampleUrl: (
      <p>
        bsky.app/profile/<u>username</u>
      </p>
    ),
    allowedDomains: ["bsky.app"],
    logo: (
      <svg
        className="h-5 w-5"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="-20 -20 400 350"
        fill="#1185fd"
        aria-hidden="true"
      >
        <title>Bluesky</title>
        <path d="M180 141.964C163.699 110.262 119.308 51.1817 78.0347 22.044C38.4971 -5.86834 23.414 -1.03207 13.526 3.43594C2.08093 8.60755 0 26.1785 0 36.5164C0 46.8542 5.66748 121.272 9.36416 133.694C21.5786 174.738 65.0603 188.607 105.104 184.156C107.151 183.852 109.227 183.572 111.329 183.312C109.267 183.642 107.19 183.924 105.104 184.156C46.4204 192.847 -5.69621 214.233 62.6582 290.33C137.848 368.18 165.705 273.637 180 225.702C194.295 273.637 210.76 364.771 295.995 290.33C360 225.702 313.58 192.85 254.896 184.158C252.81 183.926 250.733 183.645 248.671 183.315C250.773 183.574 252.849 183.855 254.896 184.158C294.94 188.61 338.421 174.74 350.636 133.697C354.333 121.275 360 46.8568 360 36.519C360 26.1811 357.919 8.61012 346.474 3.43851C336.586 -1.02949 321.503 -5.86576 281.965 22.0466C240.692 51.1843 196.301 110.262 180 141.964Z"></path>
      </svg>
    ),
  },
  {
    type: "regular",
    name: "Cal.com",
    allowedDomains: ["cal.com", "i.cal.com"],
    idReadableName: "username",
    exampleUrl: (
      <p>
        cal.com/<u>username</u>
      </p>
    ),
    logo: (
      <>
        <Image
          src={calComLogoSrc}
          alt="Cal.com"
          title="Cal.com"
          className="h-5 w-5 shrink-0"
        />
      </>
    ),
  },
  {
    type: "regular",
    name: "Calendly",
    idReadableName: "username/calendarName",
    exampleUrl: (
      <p>
        calendly.com/<u>username/calendarName</u>
      </p>
    ),
    allowedDomains: ["calendly.com", "www.calendly.com"],
    logo: (
      <svg
        className="h-5 w-5"
        version="1.1"
        id="katman_1"
        xmlns="http://www.w3.org/2000/svg"
        xmlnsXlink="http://www.w3.org/1999/xlink"
        x="0px"
        y="0px"
        viewBox="185 45 480 500"
        enableBackground="new 0 0 841.89 595.28"
        xmlSpace="preserve"
      >
        <title>Calendly</title>
        <path
          fill="#3664AE"
          d="M505.27,365.28c-14.79,12.86-33.19,28.86-66.71,28.86h-20.01c-24.22,0-46.25-8.62-62.01-24.28
      c-15.39-15.3-23.89-36.22-23.89-58.94v-26.87c0-22.72,8.48-43.66,23.89-58.94c15.77-15.66,37.79-24.28,62.01-24.28h20.01
      c33.51,0,51.92,16,66.71,28.86c15.34,13.34,28.59,24.86,63.89,24.86c5.48,0,10.86-0.43,16.09-1.26c-0.04-0.11-0.08-0.2-0.12-0.3
      c-2.1-5.1-4.57-10.12-7.42-14.96l-23.6-40.1c-21.65-36.8-61.68-59.46-104.98-59.46h-47.21c-43.3,0-83.33,22.67-104.98,59.46
      l-23.6,40.1c-21.65,36.8-21.65,82.12,0,118.91l23.6,40.1c21.65,36.8,61.68,59.45,104.98,59.45h47.21
      c43.3,0,83.33-22.67,104.98-59.45l23.6-40.1c2.85-4.85,5.32-9.85,7.42-14.95c0.04-0.11,0.08-0.2,0.12-0.3
      c-5.23-0.83-10.59-1.26-16.09-1.26C533.87,340.42,520.61,351.94,505.27,365.28z"
        />
        <path
          fill="#3664AE"
          d="M438.57,225.16h-20.01c-36.86,0-61.09,25.83-61.09,58.89v26.87c0,33.06,24.22,58.89,61.09,58.89h20.01
      c53.71,0,49.49-53.72,130.59-53.72c7.77,0,15.45,0.7,22.92,2.06c2.46-13.66,2.46-27.64,0-41.31c-7.48,1.36-15.15,2.06-22.92,2.06
      C488.06,278.89,492.28,225.16,438.57,225.16z"
        />
        <path
          fill="#3664AE"
          d="M638.66,337.76c-13.85-10.02-29.74-16.56-46.59-19.64c-0.03,0.13-0.04,0.26-0.07,0.39
      c-1.44,7.87-3.69,15.62-6.77,23.14c14.22,2.26,27.32,7.5,38.52,15.55c-0.04,0.12-0.07,0.24-0.11,0.37
      c-6.46,20.57-16.2,39.96-28.93,57.6c-12.58,17.42-27.79,32.76-45.22,45.57c-36.18,26.62-79.27,40.68-124.63,40.68
      c-28.08,0-55.31-5.39-80.94-16.02c-24.75-10.27-46.99-24.98-66.11-43.73c-19.11-18.75-34.1-40.56-44.57-64.85
      c-10.83-25.14-16.33-51.85-16.33-79.4c0-27.55,5.5-54.26,16.33-79.4c10.47-24.28,25.46-46.1,44.57-64.85
      c19.11-18.75,41.35-33.45,66.11-43.73c25.62-10.63,52.85-16.02,80.94-16.02c45.36,0,88.45,14.06,124.63,40.68
      c17.43,12.82,32.63,28.15,45.22,45.57c12.73,17.65,22.47,37.04,28.93,57.6c0.04,0.13,0.08,0.25,0.11,0.37
      c-11.19,8.04-24.3,13.3-38.52,15.55c3.08,7.53,5.34,15.3,6.77,23.17c0.03,0.13,0.04,0.25,0.07,0.38
      c16.85-3.08,32.73-9.62,46.59-19.64c13.28-9.64,10.71-20.53,8.69-26.99C618.08,136.9,529.55,69.12,424.87,69.12
      c-128.55,0-232.75,102.22-232.75,228.32c0,126.1,104.21,228.32,232.75,228.32c104.68,0,193.21-67.79,222.48-161.05
      C649.38,358.29,651.96,347.41,638.66,337.76z"
        />
        <path
          fill="#5FC2D6"
          d="M585.25,253.26c-5.23,0.83-10.59,1.26-16.09,1.26c-35.29,0-48.55-11.52-63.89-24.86
      c-14.79-12.86-33.19-28.86-66.71-28.86h-20.01c-24.22,0-46.25,8.62-62.01,24.28c-15.39,15.3-23.89,36.22-23.89,58.94v26.87
      c0,22.72,8.48,43.66,23.89,58.94c15.77,15.66,37.79,24.28,62.01,24.28h20.01c33.51,0,51.92-16.01,66.71-28.86
      c15.34-13.34,28.59-24.86,63.89-24.86c5.48,0,10.86,0.43,16.09,1.26c3.08-7.52,5.32-15.28,6.77-23.14c0.03-0.13,0.04-0.26,0.07-0.39
      c-7.48-1.36-15.15-2.06-22.92-2.06c-81.1,0-76.88,53.72-130.59,53.72h-20.01c-36.86,0-61.09-25.83-61.09-58.89v-26.87
      c0-33.06,24.22-58.89,61.09-58.89h20.01c53.71,0,49.5,53.72,130.59,53.72c7.77,0,15.45-0.7,22.92-2.06
      c-0.03-0.13-0.04-0.25-0.07-0.38C590.59,268.56,588.33,260.8,585.25,253.26z"
        />
        <path
          fill="#5FC2D6"
          d="M585.25,253.26c-5.23,0.83-10.59,1.26-16.09,1.26c-35.29,0-48.55-11.52-63.89-24.86
      c-14.79-12.86-33.19-28.86-66.71-28.86h-20.01c-24.22,0-46.25,8.62-62.01,24.28c-15.39,15.3-23.89,36.22-23.89,58.94v26.87
      c0,22.72,8.48,43.66,23.89,58.94c15.77,15.66,37.79,24.28,62.01,24.28h20.01c33.51,0,51.92-16.01,66.71-28.86
      c15.34-13.34,28.59-24.86,63.89-24.86c5.48,0,10.86,0.43,16.09,1.26c3.08-7.52,5.32-15.28,6.77-23.14c0.03-0.13,0.04-0.26,0.07-0.39
      c-7.48-1.36-15.15-2.06-22.92-2.06c-81.1,0-76.88,53.72-130.59,53.72h-20.01c-36.86,0-61.09-25.83-61.09-58.89v-26.87
      c0-33.06,24.22-58.89,61.09-58.89h20.01c53.71,0,49.5,53.72,130.59,53.72c7.77,0,15.45-0.7,22.92-2.06
      c-0.03-0.13-0.04-0.25-0.07-0.38C590.59,268.56,588.33,260.8,585.25,253.26z"
        />
      </svg>
    ),
  },
  {
    type: "prefix",
    name: "Discord",
    idReadableName: "username#0001 or username",
    logo: (
      <svg
        className="h-5 w-5"
        viewBox="0 0 256 199"
        xmlns="http://www.w3.org/2000/svg"
        preserveAspectRatio="xMidYMid"
      >
        <path
          d="M216.856 16.597A208.502 208.502 0 0 0 164.042 0c-2.275 4.113-4.933 9.645-6.766 14.046-19.692-2.961-39.203-2.961-58.533 0-1.832-4.4-4.55-9.933-6.846-14.046a207.809 207.809 0 0 0-52.855 16.638C5.618 67.147-3.443 116.4 1.087 164.956c22.169 16.555 43.653 26.612 64.775 33.193A161.094 161.094 0 0 0 79.735 175.3a136.413 136.413 0 0 1-21.846-10.632 108.636 108.636 0 0 0 5.356-4.237c42.122 19.702 87.89 19.702 129.51 0a131.66 131.66 0 0 0 5.355 4.237 136.07 136.07 0 0 1-21.886 10.653c4.006 8.02 8.638 15.67 13.873 22.848 21.142-6.58 42.646-16.637 64.815-33.213 5.316-56.288-9.08-105.09-38.056-148.36ZM85.474 135.095c-12.645 0-23.015-11.805-23.015-26.18s10.149-26.2 23.015-26.2c12.867 0 23.236 11.804 23.015 26.2.02 14.375-10.148 26.18-23.015 26.18Zm85.051 0c-12.645 0-23.014-11.805-23.014-26.18s10.148-26.2 23.014-26.2c12.867 0 23.236 11.804 23.015 26.2 0 14.375-10.148 26.18-23.015 26.18Z"
          fill="#5865F2"
        />
      </svg>
    ),
    prefix: "discord:",
  },
  {
    type: "email",
    name: "Email",
    idReadableName: "you@example.com",
    logo: (
      <svg height="16" strokeLinejoin="round" viewBox="0 0 16 16" width="16">
        <title>Email</title>
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M8 0C3.57757 0 0 3.61682 0 8.03093C0 12.411 3.54999 16 7.9384 16C9.42621 16 10.8841 15.5819 12.1457 14.7934L12.3975 14.636L11.6025 13.364L11.3507 13.5214C10.3275 14.1609 9.14508 14.5 7.9384 14.5C4.38672 14.5 1.5 11.5909 1.5 8.03093C1.5 4.43692 4.4143 1.5 8 1.5C11.5899 1.5 14.5 4.41015 14.5 8V8.60714C14.5 9.3764 13.8764 10 13.1071 10C12.2195 10 11.5 9.28046 11.5 8.39286V8V4.5H10V5.12734C9.43308 4.73191 8.74362 4.5 8 4.5C6.067 4.5 4.5 6.067 4.5 8C4.5 9.933 6.067 11.5 8 11.5C9.05713 11.5 10.0048 11.0313 10.6466 10.2904C11.2148 11.0262 12.1056 11.5 13.1071 11.5C14.7048 11.5 16 10.2048 16 8.60714V8C16 3.58172 12.4183 0 8 0ZM10 8C10 6.89543 9.10457 6 8 6C6.89543 6 6 6.89543 6 8C6 9.10457 6.89543 10 8 10C9.10457 10 10 9.10457 10 8Z"
          fill="currentColor"
        ></path>
      </svg>
    ),
  },
  {
    type: "regular",
    name: "Github",
    allowedDomains: ["github.com", "www.github.com"],
    exampleUrl: (
      <p>
        github.com/<u>username</u>
      </p>
    ),
    idReadableName: "username",
    logo: (
      <svg
        className="h-5 w-5"
        viewBox="0 0 256 250"
        fill="#000"
        xmlns="http://www.w3.org/2000/svg"
        preserveAspectRatio="xMidYMid"
      >
        <title>Github</title>
        <path d="M128.001 0C57.317 0 0 57.307 0 128.001c0 56.554 36.676 104.535 87.535 121.46 6.397 1.185 8.746-2.777 8.746-6.158 0-3.052-.12-13.135-.174-23.83-35.61 7.742-43.124-15.103-43.124-15.103-5.823-14.795-14.213-18.73-14.213-18.73-11.613-7.944.876-7.78.876-7.78 12.853.902 19.621 13.19 19.621 13.19 11.417 19.568 29.945 13.911 37.249 10.64 1.149-8.272 4.466-13.92 8.127-17.116-28.431-3.236-58.318-14.212-58.318-63.258 0-13.975 5-25.394 13.188-34.358-1.329-3.224-5.71-16.242 1.24-33.874 0 0 10.749-3.44 35.21 13.121 10.21-2.836 21.16-4.258 32.038-4.307 10.878.049 21.837 1.47 32.066 4.307 24.431-16.56 35.165-13.12 35.165-13.12 6.967 17.63 2.584 30.65 1.255 33.873 8.207 8.964 13.173 20.383 13.173 34.358 0 49.163-29.944 59.988-58.447 63.157 4.591 3.972 8.682 11.762 8.682 23.704 0 17.126-.148 30.91-.148 35.126 0 3.407 2.304 7.398 8.792 6.14C219.37 232.5 256 184.537 256 128.002 256 57.307 198.691 0 128.001 0Zm-80.06 182.34c-.282.636-1.283.827-2.194.39-.929-.417-1.45-1.284-1.15-1.922.276-.655 1.279-.838 2.205-.399.93.418 1.46 1.293 1.139 1.931Zm6.296 5.618c-.61.566-1.804.303-2.614-.591-.837-.892-.994-2.086-.375-2.66.63-.566 1.787-.301 2.626.591.838.903 1 2.088.363 2.66Zm4.32 7.188c-.785.545-2.067.034-2.86-1.104-.784-1.138-.784-2.503.017-3.05.795-.547 2.058-.055 2.861 1.075.782 1.157.782 2.522-.019 3.08Zm7.304 8.325c-.701.774-2.196.566-3.29-.49-1.119-1.032-1.43-2.496-.726-3.27.71-.776 2.213-.558 3.315.49 1.11 1.03 1.45 2.505.701 3.27Zm9.442 2.81c-.31 1.003-1.75 1.459-3.199 1.033-1.448-.439-2.395-1.613-2.103-2.626.301-1.01 1.747-1.484 3.207-1.028 1.446.436 2.396 1.602 2.095 2.622Zm10.744 1.193c.036 1.055-1.193 1.93-2.715 1.95-1.53.034-2.769-.82-2.786-1.86 0-1.065 1.202-1.932 2.733-1.958 1.522-.03 2.768.818 2.768 1.868Zm10.555-.405c.182 1.03-.875 2.088-2.387 2.37-1.485.271-2.861-.365-3.05-1.386-.184-1.056.893-2.114 2.376-2.387 1.514-.263 2.868.356 3.061 1.403Z" />
      </svg>
    ),
  },
  {
    type: "regular",
    name: "Gitlab",
    allowedDomains: ["gitlab.com", "www.gitlab.com"],
    exampleUrl: (
      <p>
        gitlab.com/<u>username</u>
      </p>
    ),
    idReadableName: "username",
    logo: (
      <svg
        className="h-5 w-5"
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <title>Gitlab</title>
        <path
          d="m31.46 12.78-.04-.12-4.35-11.35A1.14 1.14 0 0 0 25.94.6c-.24 0-.47.1-.66.24-.19.15-.33.36-.39.6l-2.94 9h-11.9l-2.94-9A1.14 1.14 0 0 0 6.07.58a1.15 1.15 0 0 0-1.14.72L.58 12.68l-.05.11a8.1 8.1 0 0 0 2.68 9.34l.02.01.04.03 6.63 4.97 3.28 2.48 2 1.52a1.35 1.35 0 0 0 1.62 0l2-1.52 3.28-2.48 6.67-5h.02a8.09 8.09 0 0 0 2.7-9.36Z"
          fill="#E24329"
        />
        <path
          d="m31.46 12.78-.04-.12a14.75 14.75 0 0 0-5.86 2.64l-9.55 7.24 6.09 4.6 6.67-5h.02a8.09 8.09 0 0 0 2.67-9.36Z"
          fill="#FC6D26"
        />
        <path
          d="m9.9 27.14 3.28 2.48 2 1.52a1.35 1.35 0 0 0 1.62 0l2-1.52 3.28-2.48-6.1-4.6-6.07 4.6Z"
          fill="#FCA326"
        />
        <path
          d="M6.44 15.3a14.71 14.71 0 0 0-5.86-2.63l-.05.12a8.1 8.1 0 0 0 2.68 9.34l.02.01.04.03 6.63 4.97 6.1-4.6-9.56-7.24Z"
          fill="#FC6D26"
        />
      </svg>
    ),
  },
  {
    type: "regular",
    name: "Google Calendar",
    idReadableName: "calendarId",
    exampleUrl: (
      <p>
        calendar.app.google/<u>calendarId</u>
      </p>
    ),
    allowedDomains: ["calendar.app.google"],
    logo: (
      <svg
        className="h-5 w-5"
        xmlns="http://www.w3.org/2000/svg"
        xmlnsXlink="http://www.w3.org/1999/xlink"
        version="1.1"
        id="Livello_1"
        x="0px"
        y="0px"
        viewBox="0 0 200 200"
        enableBackground="new 0 0 200 200"
        xmlSpace="preserve"
      >
        <title>Google Calendar</title>
        <g>
          <g transform="translate(3.75 3.75)">
            <path
              fill="#FFFFFF"
              d="M148.882,43.618l-47.368-5.263l-57.895,5.263L38.355,96.25l5.263,52.632l52.632,6.579l52.632-6.579    l5.263-53.947L148.882,43.618z"
            />
            <path
              fill="#1A73E8"
              d="M65.211,125.276c-3.934-2.658-6.658-6.539-8.145-11.671l9.132-3.763c0.829,3.158,2.276,5.605,4.342,7.342    c2.053,1.737,4.553,2.592,7.474,2.592c2.987,0,5.553-0.908,7.697-2.724s3.224-4.132,3.224-6.934c0-2.868-1.132-5.211-3.395-7.026    s-5.105-2.724-8.5-2.724h-5.276v-9.039H76.5c2.921,0,5.382-0.789,7.382-2.368c2-1.579,3-3.737,3-6.487    c0-2.447-0.895-4.395-2.684-5.855s-4.053-2.197-6.803-2.197c-2.684,0-4.816,0.711-6.395,2.145s-2.724,3.197-3.447,5.276    l-9.039-3.763c1.197-3.395,3.395-6.395,6.618-8.987c3.224-2.592,7.342-3.895,12.342-3.895c3.697,0,7.026,0.711,9.974,2.145    c2.947,1.434,5.263,3.421,6.934,5.947c1.671,2.539,2.5,5.382,2.5,8.539c0,3.224-0.776,5.947-2.329,8.184    c-1.553,2.237-3.461,3.947-5.724,5.145v0.539c2.987,1.25,5.421,3.158,7.342,5.724c1.908,2.566,2.868,5.632,2.868,9.211    s-0.908,6.776-2.724,9.579c-1.816,2.803-4.329,5.013-7.513,6.618c-3.197,1.605-6.789,2.421-10.776,2.421    C73.408,129.263,69.145,127.934,65.211,125.276z"
            />
            <path
              fill="#1A73E8"
              d="M121.25,79.961l-9.974,7.25l-5.013-7.605l17.987-12.974h6.895v61.197h-9.895L121.25,79.961z"
            />
            <path
              fill="#EA4335"
              d="M148.882,196.25l47.368-47.368l-23.684-10.526l-23.684,10.526l-10.526,23.684L148.882,196.25z"
            />
            <path
              fill="#34A853"
              d="M33.092,172.566l10.526,23.684h105.263v-47.368H43.618L33.092,172.566z"
            />
            <path
              fill="#4285F4"
              d="M12.039-3.75C3.316-3.75-3.75,3.316-3.75,12.039v136.842l23.684,10.526l23.684-10.526V43.618h105.263    l10.526-23.684L148.882-3.75H12.039z"
            />
            <path
              fill="#188038"
              d="M-3.75,148.882v31.579c0,8.724,7.066,15.789,15.789,15.789h31.579v-47.368H-3.75z"
            />
            <path
              fill="#FBBC04"
              d="M148.882,43.618v105.263h47.368V43.618l-23.684-10.526L148.882,43.618z"
            />
            <path
              fill="#1967D2"
              d="M196.25,43.618V12.039c0-8.724-7.066-15.789-15.789-15.789h-31.579v47.368H196.25z"
            />
          </g>
        </g>
      </svg>
    ),
  },
  {
    type: "regular",
    name: "Google Scholar",
    allowedDomains: ["scholar.google.com"],
    rootUrl: "scholar.google.com/citations?user=",
    idReadableName: "userId",
    exampleUrl: (
      <p>
        scholar.google.com/citations?user=<u>userId</u>
      </p>
    ),
    logo: (
      <svg
        className="h-5 w-5"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 512 512"
      >
        <title>Google Scholar</title>
        <path fill="#4285f4" d="M256 411.12L0 202.667 256 0z" />
        <path fill="#356ac3" d="M256 411.12l256-208.453L256 0z" />
        <circle fill="#a0c3ff" cx="256" cy="362.667" r="149.333" />
        <path
          fill="#76a7fa"
          d="M121.037 298.667c23.968-50.453 75.392-85.334 134.963-85.334s110.995 34.881 134.963 85.334H121.037z"
        />
      </svg>
    ),
  },
  {
    type: "regular",
    name: "Instagram",
    idReadableName: "username",
    exampleUrl: (
      <p>
        instagram.com/<u>username</u>
      </p>
    ),
    allowedDomains: ["instagram.com", "www.instagram.com"],
    logo: (
      <svg
        className="h-5 w-5"
        xmlns="http://www.w3.org/2000/svg"
        xmlnsXlink="http://www.w3.org/1999/xlink"
        viewBox="0 0 64 64"
      >
        <title>Instagram</title>
        <defs>
          <radialGradient
            xlinkHref="#B"
            id="A"
            cx="673.845"
            cy="1118.777"
            fx="673.845"
            fy="1118.777"
            r="646.025"
            gradientTransform="matrix(1.0070894,-0.16908936,0.10282533,0.61126605,-712.34381,-507.71826)"
          />
          <linearGradient id="B" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#fed576" />
            <stop offset=".263" stopColor="#f47133" />
            <stop offset=".609" stopColor="#bc3081" />
            <stop offset="1" stopColor="#4c63d2" />
          </linearGradient>
          <radialGradient
            xlinkHref="#B"
            id="C"
            gradientTransform="matrix(1.0070894,-0.16908936,0.10282533,0.61126605,-712.34381,-507.71826)"
            cx="673.845"
            cy="1118.777"
            fx="673.845"
            fy="1118.777"
            r="646.025"
          />
        </defs>
        <g transform="matrix(.205031 0 0 .205031 -6.4757 55.842695)">
          <path
            d="M187.796-195.814c-2.745 0-5.46.14-8.135.414s-5.313.68-7.906 1.213-5.14 1.193-7.636 1.972l-7.326 2.69-6.975 3.368-6.582 4.005-6.15 4.6-5.675 5.155-5.16 5.67-4.605 6.143-4.01 6.576-3.37 6.967c-1.013 2.383-1.914 4.826-2.694 7.32s-1.44 5.04-1.974 7.63-.94 5.225-1.215 7.898-.413 5.385-.413 8.127.14 5.454.413 8.127a78.99 78.99 0 0 0 1.215 7.899c.534 2.6 1.194 5.136 1.974 7.63s1.68 4.936 2.694 7.32l3.37 6.967 4.01 6.575 4.605 6.144 5.16 5.67 5.675 5.155 6.15 4.6 6.582 4.005 6.975 3.368 7.326 2.69 7.636 1.972a79.21 79.21 0 0 0 7.906 1.214 80.02 80.02 0 0 0 8.135.413c2.745 0 5.46-.14 8.134-.413a79.21 79.21 0 0 0 7.906-1.214l7.637-1.972 7.326-2.69 6.974-3.368 6.583-4.005 6.15-4.6 5.676-5.155 5.16-5.67 4.605-6.144 4.01-6.575 3.37-6.967 2.694-7.32c.78-2.494 1.44-5.04 1.974-7.63l1.215-7.9c.274-2.673.414-5.385.414-8.127s-.14-5.454-.414-8.127a78.97 78.97 0 0 0-1.215-7.898c-.534-2.6-1.194-5.135-1.974-7.63l-2.694-7.32-3.37-6.967-4.01-6.576-4.605-6.143-5.16-5.67-5.676-5.155-6.15-4.6-6.583-4.005-6.974-3.368-7.326-2.69-7.637-1.972-7.906-1.213a80 80 0 0 0-8.134-.414zm0 27.526c1.815 0 3.606.09 5.37.268l5.2.787 5.023 1.28 4.81 1.747 4.573 2.19 4.3 2.605 4.02 2.997 3.706 3.362 3.365 3.702 3 4.016 2.608 4.306 2.19 4.57c.658 1.564 1.242 3.167 1.75 4.806s.935 3.314 1.28 5.02.6 3.442.787 5.205l.268 5.366c0 1.813-.09 3.603-.268 5.367s-.44 3.5-.787 5.205-.775 3.38-1.28 5.02l-1.75 4.806-2.19 4.57-2.608 4.305-3 4.017-3.365 3.702-3.706 3.362-4.02 2.997-4.3 2.605-4.573 2.19-4.81 1.747-5.023 1.28-5.2.786a53.78 53.78 0 0 1-5.371.268 53.8 53.8 0 0 1-5.372-.268l-5.2-.786c-1.707-.346-3.383-.774-5.024-1.28l-4.81-1.747-4.573-2.19-4.3-2.605-4.02-2.997-3.706-3.362-3.365-3.702-3-4.017-2.608-4.305-2.19-4.57-1.75-4.806-1.28-5.02-.787-5.205a53.63 53.63 0 0 1-.268-5.367 53.61 53.61 0 0 1 .268-5.366c.177-1.763.44-3.5.787-5.205a52.11 52.11 0 0 1 1.281-5.019l1.75-4.806 2.19-4.57 2.608-4.306 3-4.016 3.365-3.702 3.706-3.362 4.02-2.997 4.3-2.605 4.573-2.19a51.97 51.97 0 0 1 4.811-1.747l5.024-1.28c1.707-.346 3.445-.61 5.2-.787a53.8 53.8 0 0 1 5.372-.268z"
            fill="url(#C)"
          />
          <path
            d="M270.86-218.5a19.009 19.134 0 0 0-1.898.096 19.009 19.134 0 0 0-1.879.286 19.009 19.134 0 0 0-1.841.473 19.009 19.134 0 0 0-1.785.656 19.009 19.134 0 0 0-1.711.833 19.009 19.134 0 0 0-1.62.999 19.009 19.134 0 0 0-1.513 1.158 19.009 19.134 0 0 0-1.39 1.303 19.009 19.134 0 0 0-1.254 1.437 19.009 19.134 0 0 0-1.105 1.556 19.009 19.134 0 0 0-.945 1.658 19.009 19.134 0 0 0-.777 1.746 19.009 19.134 0 0 0-.599 1.815 19.009 19.134 0 0 0-.416 1.866 19.009 19.134 0 0 0-.229 1.898 19.009 19.134 0 0 0-.048 1.354 19.009 19.134 0 0 0 .095 1.911 19.009 19.134 0 0 0 .284 1.891 19.009 19.134 0 0 0 .47 1.853 19.009 19.134 0 0 0 .652 1.797 19.009 19.134 0 0 0 .827 1.723 19.009 19.134 0 0 0 .993 1.631 19.009 19.134 0 0 0 1.15 1.522 19.009 19.134 0 0 0 1.295 1.4 19.009 19.134 0 0 0 1.428 1.262 19.009 19.134 0 0 0 1.546 1.113 19.009 19.134 0 0 0 1.649.952 19.009 19.134 0 0 0 1.734.782 19.009 19.134 0 0 0 1.803.603 19.009 19.134 0 0 0 1.854.418 19.009 19.134 0 0 0 1.886.231 19.009 19.134 0 0 0 1.345.048 19.009 19.134 0 0 0 1.898-.095 19.009 19.134 0 0 0 1.879-.286 19.009 19.134 0 0 0 1.841-.473 19.009 19.134 0 0 0 1.785-.656 19.009 19.134 0 0 0 1.711-.832 19.009 19.134 0 0 0 1.62-1 19.009 19.134 0 0 0 1.513-1.157 19.009 19.134 0 0 0 1.39-1.304 19.009 19.134 0 0 0 1.254-1.437 19.009 19.134 0 0 0 1.105-1.556 19.009 19.134 0 0 0 .945-1.659 19.009 19.134 0 0 0 .777-1.746 19.009 19.134 0 0 0 .599-1.815 19.009 19.134 0 0 0 .416-1.866 19.009 19.134 0 0 0 .229-1.898 19.009 19.134 0 0 0 .048-1.354 19.009 19.134 0 0 0-.095-1.91 19.009 19.134 0 0 0-.284-1.891 19.009 19.134 0 0 0-.47-1.853 19.009 19.134 0 0 0-.652-1.797 19.009 19.134 0 0 0-.827-1.723 19.009 19.134 0 0 0-.993-1.631 19.009 19.134 0 0 0-1.151-1.523 19.009 19.134 0 0 0-1.294-1.4 19.009 19.134 0 0 0-1.428-1.262 19.009 19.134 0 0 0-1.546-1.112 19.009 19.134 0 0 0-1.649-.952 19.009 19.134 0 0 0-1.734-.782 19.009 19.134 0 0 0-1.803-.603 19.009 19.134 0 0 0-1.854-.419 19.009 19.134 0 0 0-1.886-.23 19.009 19.134 0 0 0-1.345-.048z"
            fill="url(#C)"
          />
          <path
            d="M172.658-272.08c-8.682-.014-16.43.022-23.39.12l-18.66.5c-5.528.24-10.412.553-14.796.958-2.192.202-4.26.428-6.22.677a136 136 0 0 0-5.579.821c-1.765.3-3.44.624-5.046.976s-3.14.732-4.62 1.14a81.54 81.54 0 0 0-4.305 1.316c-1.394.47-2.754.968-4.097 1.5-2.686 1.064-5.306 2.258-8.004 3.596-2.076 1.03-3.994 2.073-5.816 3.177s-3.548 2.27-5.238 3.54a69.42 69.42 0 0 0-5.027 4.182c-1.682 1.532-3.4 3.217-5.185 5.1-2.243 2.353-4.192 4.547-5.922 6.7-.865 1.076-1.675 2.14-2.438 3.21a62.1 62.1 0 0 0-2.163 3.232c-.68 1.09-1.324 2.2-1.94 3.342a67.2 67.2 0 0 0-1.773 3.538c-1.138 2.444-2.2 5.076-3.26 8.014a91.85 91.85 0 0 0-2.111 6.598c-.633 2.274-1.196 4.653-1.698 7.226s-.94 5.34-1.325 8.4a203.95 203.95 0 0 0-.994 10.089c-.28 3.706-.512 7.784-.702 12.323l-.45 15.092-.242 18.397-.07 22.237.205 32.337.64 24.5.493 9.57.616 7.93a138.68 138.68 0 0 0 .741 6.396c.27 1.888.56 3.54.872 4.97a112.08 112.08 0 0 0 2.244 8.636 97.95 97.95 0 0 0 2.83 8.06c1.042 2.59 2.182 5.088 3.422 7.492s2.58 4.714 4.02 6.933 2.98 4.347 4.624 6.384a75.68 75.68 0 0 0 5.233 5.844c1.847 1.86 3.795 3.63 5.848 5.312a82.35 82.35 0 0 0 6.47 4.79c2.073 1.386 4.124 2.655 6.19 3.82s4.15 2.222 6.292 3.183 4.338 1.826 6.632 2.604 4.684 1.47 7.21 2.084 5.2 1.153 8.03 1.623 5.855.873 9.087 1.22 6.68.634 10.385.874 7.665.432 11.92.586c6.573.238 16.523.377 27.997.43l37.145-.075 35.174-.493 13.374-.376 8.713-.448c1.87-.152 3.7-.332 5.466-.543s3.508-.452 5.204-.726 3.354-.58 4.983-.92a101.43 101.43 0 0 0 4.804-1.123c1.576-.4 3.13-.855 4.668-1.338s3.06-1.005 4.573-1.565a100.05 100.05 0 0 0 4.522-1.801c1.503-.64 3.004-1.324 4.51-2.05 2.313-1.114 4.175-2.043 5.81-2.95a40.27 40.27 0 0 0 4.434-2.824c1.396-1.028 2.784-2.198 4.384-3.672s3.413-3.25 5.658-5.496c1.973-1.972 3.637-3.686 5.072-5.245s2.644-2.962 3.704-4.314a45.89 45.89 0 0 0 2.82-4.002c.847-1.35 1.627-2.752 2.422-4.307 1.196-2.34 2.26-4.507 3.213-6.598a84.1 84.1 0 0 0 2.534-6.148 67.86 67.86 0 0 0 1.951-6.295c.564-2.19 1.05-4.502 1.47-7.038s.775-5.296 1.083-8.378.57-6.488.8-10.315l.61-12.847.524-15.977.374-17.8.144-18.612-.334-36.555-.447-16.373-.61-14.058-.76-10.96c-.276-3.05-.574-5.452-.89-7.076a119.55 119.55 0 0 0-1.172-5.357 110.16 110.16 0 0 0-1.385-5.153 101.93 101.93 0 0 0-1.598-4.947c-.568-1.615-1.17-3.196-1.8-4.743s-1.312-3.058-2.022-4.537-1.454-2.922-2.235-4.332-1.595-2.785-2.446-4.126-1.737-2.648-2.66-3.92a75.09 75.09 0 0 0-2.87-3.715 73.91 73.91 0 0 0-3.082-3.508 73.62 73.62 0 0 0-3.293-3.302c-1.133-1.066-2.3-2.098-3.504-3.096a75.68 75.68 0 0 0-3.716-2.889 78.06 78.06 0 0 0-3.928-2.682 81.34 81.34 0 0 0-4.138-2.476 85.61 85.61 0 0 0-4.35-2.268c-2.442-1.187-4.7-2.24-6.917-3.174a75.03 75.03 0 0 0-6.658-2.467c-2.27-.715-4.633-1.328-7.233-1.857s-5.435-.97-8.644-1.345-6.792-.678-10.89-.93-8.707-.45-13.97-.61l-17.886-.4-22.637-.267-28.988-.178zm15.055 27.502l41.803.238 15.77.304c4.343.122 7.657.265 9.6.43 2.53.213 4.94.48 7.245.8a99.46 99.46 0 0 1 6.6 1.139c2.1.44 4.103.94 6.02 1.504s3.748 1.196 5.505 1.895 3.437 1.468 5.054 2.31a51.47 51.47 0 0 1 4.67 2.755c1.5.995 2.946 2.067 4.35 3.222s2.765 2.393 4.094 3.717c1.403 1.397 2.697 2.82 3.89 4.288a46.9 46.9 0 0 1 3.293 4.579 46.35 46.35 0 0 1 2.742 5.015c.828 1.76 1.572 3.62 2.24 5.597s1.263 4.078 1.79 6.323a97.53 97.53 0 0 1 1.386 7.195c.4 2.56.742 5.29 1.032 8.213s.53 6.04.728 9.375c.158 2.675.296 6.205.413 10.374l.293 14.215.224 34.82-.255 34.787-.306 14.174L315.473-57c-.292 4.827-.6 8.885-.968 12.417-.185 1.766-.385 3.4-.607 4.933a82.37 82.37 0 0 1-.739 4.326 62.61 62.61 0 0 1-.905 3.9 57 57 0 0 1-1.109 3.657 63.83 63.83 0 0 1-1.349 3.596 89.01 89.01 0 0 1-1.625 3.717c-.507 1.095-1.04 2.16-1.604 3.197a51.6 51.6 0 0 1-1.776 3.02c-.62.977-1.27 1.926-1.95 2.845a47.23 47.23 0 0 1-2.126 2.672 46.51 46.51 0 0 1-2.307 2.5c-.8.805-1.63 1.582-2.49 2.332s-1.752 1.47-2.675 2.164-1.878 1.36-2.865 1.998-2.005 1.25-3.056 1.834-2.135 1.142-3.25 1.673a62.94 62.94 0 0 1-3.449 1.514 69.71 69.71 0 0 1-3.65 1.355c-2.5.852-5.137 1.6-7.913 2.245a106.2 106.2 0 0 1-8.752 1.638c-1.13.165-3.727.32-7.447.464l-14.176.394-40.19.522-42.066.066-16.52-.176-10.727-.334-7.91-.556c-2.456-.207-4.74-.437-6.88-.698s-4.133-.552-6.008-.88a80.49 80.49 0 0 1-5.295-1.1 61.05 61.05 0 0 1-4.74-1.358c-1.505-.5-2.944-1.05-4.344-1.655s-2.76-1.268-4.107-1.992-2.68-1.51-4.028-2.367c-1.017-.646-2-1.3-2.946-1.993s-1.86-1.384-2.74-2.108-1.725-1.47-2.54-2.238a46.45 46.45 0 0 1-2.344-2.378c-.75-.818-1.467-1.66-2.155-2.532a45.31 45.31 0 0 1-1.973-2.7 47.01 47.01 0 0 1-1.797-2.88c-.57-.99-1.112-2.014-1.627-3.07a55.36 55.36 0 0 1-1.465-3.277c-.46-1.128-.896-2.292-1.306-3.494-.82-2.405-1.54-4.965-2.166-7.695s-1.16-5.63-1.612-8.72-.816-6.366-1.106-9.848c-.214-2.565-.384-6.56-.514-11.6l-.272-17.925.1-45.695.787-43.664.6-15.384.34-5.085c.118-1.358.24-2.364.365-2.968.412-1.987.827-3.836 1.256-5.567a91.2 91.2 0 0 1 1.337-4.863c.466-1.518.957-2.94 1.482-4.287a47.04 47.04 0 0 1 1.691-3.841c.606-1.22 1.257-2.388 1.964-3.525s1.47-2.24 2.302-3.337 1.728-2.18 2.703-3.278 2.028-2.207 3.17-3.35a68.3 68.3 0 0 1 4.154-3.845 52.29 52.29 0 0 1 4.24-3.249c1.443-1 2.923-1.89 4.464-2.708s3.143-1.557 4.828-2.222 3.455-1.26 5.33-1.8a74.71 74.71 0 0 1 5.97-1.413c2.112-.414 4.355-.775 6.75-1.09s4.943-.587 7.667-.823c1.9-.164 5.174-.31 9.485-.433l15.69-.31 41.738-.255z"
            fill="url(#A)"
          />
        </g>
      </svg>
    ),
  },
  {
    type: "regular",
    name: "LinkedIn",
    idReadableName: "username",
    exampleUrl: (
      <p>
        linkedin.com/in/<u>username</u>
      </p>
    ),
    allowedDomains: ["linkedin.com", "www.linkedin.com"],
    otherHosts: /^[a-z]{2}\.linkedin\.com$/i, // a country's site
    rootUrl: "linkedin.com/in",
    logo: (
      <svg
        className="h-5 w-5"
        xmlns="http://www.w3.org/2000/svg"
        preserveAspectRatio="xMidYMid"
        viewBox="0 0 256 256"
      >
        <title>LinkedIn</title>
        <path
          d="M218.123 218.127h-37.931v-59.403c0-14.165-.253-32.4-19.728-32.4-19.756 0-22.779 15.434-22.779 31.369v60.43h-37.93V95.967h36.413v16.694h.51a39.907 39.907 0 0 1 35.928-19.733c38.445 0 45.533 25.288 45.533 58.186l-.016 67.013ZM56.955 79.27c-12.157.002-22.014-9.852-22.016-22.009-.002-12.157 9.851-22.014 22.008-22.016 12.157-.003 22.014 9.851 22.016 22.008A22.013 22.013 0 0 1 56.955 79.27m18.966 138.858H37.95V95.967h37.97v122.16ZM237.033.018H18.89C8.58-.098.125 8.161-.001 18.471v219.053c.122 10.315 8.576 18.582 18.89 18.474h218.144c10.336.128 18.823-8.139 18.966-18.474V18.454c-.147-10.33-8.635-18.588-18.966-18.453"
          fill="#0A66C2"
        />
      </svg>
    ),
  },
  {
    type: "prefix",
    name: "Matrix",
    prefix: "matrix:",
    idReadableName: "@username:server",
    address: isMatrixAddress,
    logo: (
      <svg
        className="h-5 w-5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <title>Matrix</title>
        <path d="M5 3H3v18h2M19 3h2v18h-2" />
        <path d="M7.5 16V9m0 2a2 2 0 0 1 4 0v5m0-5a2 2 0 0 1 4 0v5" />
      </svg>
    ),
  },
  {
    type: "prefix",
    name: "Mastodon",
    prefix: "mastodon:",
    idReadableName: "{mastodon.server}/@username",
    exampleUrl: (
      <p>
        <u>{`{mastodon.server}`}/@username</u>
      </p>
    ),
    logo: (
      <svg
        className="h-5 w-5"
        xmlns="http://www.w3.org/2000/svg"
        fill="none"
        viewBox="0 0 61 65"
      >
        <title>Mastodon</title>
        <path
          fill="url(#a)"
          d="M60.754 14.39C59.814 7.406 53.727 1.903 46.512.836 45.294.656 40.682 0 29.997 0h-.08C19.23 0 16.938.656 15.72.836 8.705 1.873 2.299 6.82.745 13.886c-.748 3.48-.828 7.338-.689 10.877.198 5.075.237 10.142.697 15.197a71.482 71.482 0 0 0 1.664 9.968c1.477 6.056 7.458 11.096 13.317 13.152a35.718 35.718 0 0 0 19.484 1.028 28.365 28.365 0 0 0 2.107-.576c1.572-.5 3.413-1.057 4.766-2.038a.154.154 0 0 0 .062-.118v-4.899a.146.146 0 0 0-.055-.111.145.145 0 0 0-.122-.028 54 54 0 0 1-12.644 1.478c-7.328 0-9.298-3.478-9.863-4.925a15.258 15.258 0 0 1-.857-3.882.142.142 0 0 1 .178-.145 52.976 52.976 0 0 0 12.437 1.477c1.007 0 2.012 0 3.02-.026 4.213-.119 8.654-.334 12.8-1.144.103-.02.206-.038.295-.065 6.539-1.255 12.762-5.196 13.394-15.176.024-.393.083-4.115.083-4.523.003-1.386.446-9.829-.065-15.017Z"
        />
        <path
          fill="#fff"
          d="M50.394 22.237v17.35H43.52V22.749c0-3.545-1.478-5.353-4.483-5.353-3.303 0-4.958 2.139-4.958 6.364v9.217h-6.835V23.76c0-4.225-1.657-6.364-4.96-6.364-2.988 0-4.48 1.808-4.48 5.353v16.84H10.93V22.237c0-3.545.905-6.362 2.715-8.45 1.868-2.082 4.317-3.152 7.358-3.152 3.519 0 6.178 1.354 7.951 4.057l1.711 2.871 1.714-2.871c1.773-2.704 4.432-4.056 7.945-4.056 3.038 0 5.487 1.069 7.36 3.152 1.81 2.085 2.712 4.902 2.71 8.449Z"
        />
        <defs>
          <linearGradient
            id="a"
            x1="30.5"
            x2="30.5"
            y1="0"
            y2="65"
            gradientUnits="userSpaceOnUse"
          >
            <stop stopColor="#6364FF" />
            <stop offset="1" stopColor="#563ACC" />
          </linearGradient>
        </defs>
      </svg>
    ),
  },
  {
    type: "regular",
    name: "Reddit",
    idReadableName: "username",
    exampleUrl: (
      <p>
        reddit.com/user/<u>username</u>
      </p>
    ),
    allowedDomains: ["reddit.com", "www.reddit.com"],
    rootUrl: "reddit.com/user",
    logo: (
      <svg
        className="h-5 w-5"
        xmlns="http://www.w3.org/2000/svg"
        xmlnsXlink="http://www.w3.org/1999/xlink"
        viewBox="0 0 216 216"
      >
        <title>Reddit</title>
        <defs>
          <radialGradient
            id="snoo-radial-gragient"
            cx="169.75"
            cy="92.19"
            r="50.98"
            fx="169.75"
            fy="92.19"
            gradientTransform="matrix(1 0 0 .87 0 11.64)"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" stopColor="#feffff" />
            <stop offset=".4" stopColor="#feffff" />
            <stop offset=".51" stopColor="#f9fcfc" />
            <stop offset=".62" stopColor="#edf3f5" />
            <stop offset=".7" stopColor="#dee9ec" />
            <stop offset=".72" stopColor="#d8e4e8" />
            <stop offset=".76" stopColor="#ccd8df" />
            <stop offset=".8" stopColor="#c8d5dd" />
            <stop offset=".83" stopColor="#ccd6de" />
            <stop offset=".85" stopColor="#d8dbe2" />
            <stop offset=".88" stopColor="#ede3e9" />
            <stop offset=".9" stopColor="#ffebef" />
          </radialGradient>
          <radialGradient
            xlinkHref="#snoo-radial-gragient"
            id="snoo-radial-gragient-2"
            cx="47.31"
            r="50.98"
            fx="47.31"
          />
          <radialGradient
            xlinkHref="#snoo-radial-gragient"
            id="snoo-radial-gragient-3"
            cx="109.61"
            cy="85.59"
            r="153.78"
            fx="109.61"
            fy="85.59"
            gradientTransform="matrix(1 0 0 .7 0 25.56)"
          />
          <radialGradient
            id="snoo-radial-gragient-4"
            cx="-6.01"
            cy="64.68"
            r="12.85"
            fx="-6.01"
            fy="64.68"
            gradientTransform="matrix(1.07 0 0 1.55 81.08 27.26)"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" stopColor="#f60" />
            <stop offset=".5" stopColor="#ff4500" />
            <stop offset=".7" stopColor="#fc4301" />
            <stop offset=".82" stopColor="#f43f07" />
            <stop offset=".92" stopColor="#e53812" />
            <stop offset="1" stopColor="#d4301f" />
          </radialGradient>
          <radialGradient
            xlinkHref="#snoo-radial-gragient-4"
            id="snoo-radial-gragient-5"
            cx="-73.55"
            cy="64.68"
            r="12.85"
            fx="-73.55"
            fy="64.68"
            gradientTransform="matrix(-1.07 0 0 1.55 62.87 27.26)"
          />
          <radialGradient
            id="snoo-radial-gragient-6"
            cx="107.93"
            cy="166.96"
            r="45.3"
            fx="107.93"
            fy="166.96"
            gradientTransform="matrix(1 0 0 .66 0 57.4)"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" stopColor="#172e35" />
            <stop offset=".29" stopColor="#0e1c21" />
            <stop offset=".73" stopColor="#030708" />
            <stop offset="1" />
          </radialGradient>
          <radialGradient
            xlinkHref="#snoo-radial-gragient"
            id="snoo-radial-gragient-7"
            cx="147.88"
            cy="32.94"
            r="39.77"
            fx="147.88"
            fy="32.94"
            gradientTransform="matrix(1 0 0 .98 0 .54)"
          />
          <radialGradient
            id="snoo-radial-gragient-8"
            cx="131.31"
            cy="73.08"
            r="32.6"
            fx="131.31"
            fy="73.08"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset=".48" stopColor="#7a9299" />
            <stop offset=".67" stopColor="#172e35" />
            <stop offset=".75" />
            <stop offset=".82" stopColor="#172e35" />
          </radialGradient>
        </defs>
        <path
          fill="#ff4500"
          strokeWidth="0"
          d="M108 0C48.35 0 0 48.35 0 108c0 29.82 12.09 56.82 31.63 76.37l-20.57 20.57C6.98 209.02 9.87 216 15.64 216H108c59.65 0 108-48.35 108-108S167.65 0 108 0Z"
        />
        <circle
          cx="169.22"
          cy="106.98"
          r="25.22"
          fill="url(#snoo-radial-gragient)"
          strokeWidth="0"
        />
        <circle
          cx="46.78"
          cy="106.98"
          r="25.22"
          fill="url(#snoo-radial-gragient-2)"
          strokeWidth="0"
        />
        <ellipse
          cx="108.06"
          cy="128.64"
          fill="url(#snoo-radial-gragient-3)"
          strokeWidth="0"
          rx="72"
          ry="54"
        />
        <path
          fill="url(#snoo-radial-gragient-4)"
          strokeWidth="0"
          d="M86.78 123.48c-.42 9.08-6.49 12.38-13.56 12.38s-12.46-4.93-12.04-14.01c.42-9.08 6.49-15.02 13.56-15.02s12.46 7.58 12.04 16.66Z"
        />
        <path
          fill="url(#snoo-radial-gragient-5)"
          strokeWidth="0"
          d="M129.35 123.48c.42 9.08 6.49 12.38 13.56 12.38s12.46-4.93 12.04-14.01c-.42-9.08-6.49-15.02-13.56-15.02s-12.46 7.58-12.04 16.66Z"
        />
        <ellipse
          cx="79.63"
          cy="116.37"
          strokeWidth="0"
          fill="#ffc49c"
          rx="2.8"
          ry="3.05"
        />
        <ellipse
          cx="146.21"
          cy="116.37"
          strokeWidth="0"
          fill="#ffc49c"
          rx="2.8"
          ry="3.05"
        />
        <path
          fill="url(#snoo-radial-gragient-6)"
          strokeWidth="0"
          d="M108.06 142.92c-8.76 0-17.16.43-24.92 1.22-1.33.13-2.17 1.51-1.65 2.74 4.35 10.39 14.61 17.69 26.57 17.69s22.23-7.3 26.57-17.69c.52-1.23-.33-2.61-1.65-2.74-7.77-.79-16.16-1.22-24.92-1.22Z"
        />
        <circle
          cx="147.49"
          cy="49.43"
          r="17.87"
          fill="url(#snoo-radial-gragient-7)"
          strokeWidth="0"
        />
        <path
          fill="url(#snoo-radial-gragient-8)"
          strokeWidth="0"
          d="M107.8 76.92c-2.14 0-3.87-.89-3.87-2.27 0-16.01 13.03-29.04 29.04-29.04 2.14 0 3.87 1.73 3.87 3.87s-1.73 3.87-3.87 3.87c-11.74 0-21.29 9.55-21.29 21.29 0 1.38-1.73 2.27-3.87 2.27Z"
        />
        <path
          fill="#842123"
          strokeWidth="0"
          d="M62.82 122.65c.39-8.56 6.08-14.16 12.69-14.16 6.26 0 11.1 6.39 11.28 14.33.17-8.88-5.13-15.99-12.05-15.99s-13.14 6.05-13.56 15.2c-.42 9.15 4.97 13.83 12.04 13.83h.52c-6.44-.16-11.3-4.79-10.91-13.2Zm90.48 0c-.39-8.56-6.08-14.16-12.69-14.16-6.26 0-11.1 6.39-11.28 14.33-.17-8.88 5.13-15.99 12.05-15.99 7.07 0 13.14 6.05 13.56 15.2.42 9.15-4.97 13.83-12.04 13.83h-.52c6.44-.16 11.3-4.79 10.91-13.2Z"
        />
      </svg>
    ),
  },
  {
    type: "regular",
    name: "SoundCloud",
    idReadableName: "username",
    exampleUrl: (
      <p>
        soundcloud.com/<u>username</u>
      </p>
    ),
    allowedDomains: ["soundcloud.com", "www.soundcloud.com"],
    logo: (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 512 512"
        className="h-5 w-5"
      >
        <title>SoundCloud</title>
        <rect width="512" height="512" rx="15%" fill="#f50" />
        <path
          d="m59 270-3 22 3 22c0 2 3 2 3 0l3-22-3-22c0-3-3-3-3 0zm18-14c0-3-3-3-3 0l-5 36 4 35c0 3 4 3 4 0l4-35zm59-30-3 66 2 40c0 8 7 8 7 0l4-40-4-66c0-5-6-5-6 0zm-31 22-4 44 3 40c0 6 5 6 5 0l4-40-4-44c0-3-4-3-4 0zm70 84 3-40-3-88c0-6-7-6-7 0l-3 88 2 40c0 8 8 8 8 0zm68 0 2-40-2-102c0-7-10-7-10 0l-2 102 2 40c0 8 10 8 10 0zm-34 0 3-40-3-89c0-6-9-6-9 0l-2 89 2 40c0 8 9 8 9 0zm-83 0 3-40-3-41c0-3-6-3-6 0l-3 41 3 40c0 7 6 7 6 0zm-33 0 4-40-4-43c0-3-4-3-4 0l-4 43 4 40c0 4 4 4 4 0zm124-125-2 85 1 40c0 8 10 8 10 0l2-40-2-85c0-7-9-7-9 0zm-58 125 3-40-3-81c0-6-7-6-7 0l-3 81 2 40c0 8 8 8 8 0zm33 0 3-40-3-91c0-6-8-6-8 0l-3 91 3 40c0 8 8 8 8 0zm196-89c-5-57-64-94-118-73-4 2-5 3-5 6v156c0 3 2 6 5 6h137c27 0 49-22 49-49 0-37-35-57-68-46zm-138-62-3 111 3 40c0 8 10 8 10 0l3-40-3-111c0-7-10-7-10 0z"
          fill="#fff"
        />
      </svg>
    ),
  },
  {
    type: "regular",
    name: "Spotify",
    idReadableName: "username or id",
    exampleUrl: (
      <p>
        open.spotify.com/user/<u>usernameOrId</u>
      </p>
    ),
    allowedDomains: ["open.spotify.com"],
    rootUrl: "open.spotify.com/user",
    logo: (
      <svg
        viewBox="0 0 256 256"
        className="h-5 w-5"
        xmlns="http://www.w3.org/2000/svg"
        preserveAspectRatio="xMidYMid"
      >
        <title>Spotify</title>
        <path
          d="M128 0C57.308 0 0 57.309 0 128c0 70.696 57.309 128 128 128 70.697 0 128-57.304 128-128C256 57.314 198.697.007 127.998.007l.001-.006Zm58.699 184.614c-2.293 3.76-7.215 4.952-10.975 2.644-30.053-18.357-67.885-22.515-112.44-12.335a7.981 7.981 0 0 1-9.552-6.007 7.968 7.968 0 0 1 6-9.553c48.76-11.14 90.583-6.344 124.323 14.276 3.76 2.308 4.952 7.215 2.644 10.975Zm15.667-34.853c-2.89 4.695-9.034 6.178-13.726 3.289-34.406-21.148-86.853-27.273-127.548-14.92-5.278 1.594-10.852-1.38-12.454-6.649-1.59-5.278 1.386-10.842 6.655-12.446 46.485-14.106 104.275-7.273 143.787 17.007 4.692 2.89 6.175 9.034 3.286 13.72v-.001Zm1.345-36.293C162.457 88.964 94.394 86.71 55.007 98.666c-6.325 1.918-13.014-1.653-14.93-7.978-1.917-6.328 1.65-13.012 7.98-14.935C93.27 62.027 168.434 64.68 215.929 92.876c5.702 3.376 7.566 10.724 4.188 16.405-3.362 5.69-10.73 7.565-16.4 4.187h-.006Z"
          fill="#1ED760"
        />
      </svg>
    ),
  },
  {
    type: "regular",
    name: "Telegram",
    idReadableName: "username",
    exampleUrl: (
      <p>
        t.me/<u>username</u>
      </p>
    ),
    allowedDomains: ["t.me", "www.t.me"],
    logo: (
      <svg
        className="h-5 w-5"
        viewBox="0 0 256 256"
        xmlns="http://www.w3.org/2000/svg"
        preserveAspectRatio="xMidYMid"
      >
        <title>Telegram</title>
        <defs>
          <linearGradient id="a" x1="50%" x2="50%" y1="0%" y2="100%">
            <stop offset="0%" stopColor="#2AABEE" />
            <stop offset="100%" stopColor="#229ED9" />
          </linearGradient>
        </defs>
        <path
          fill="url(#a)"
          d="M128 0C94.06 0 61.48 13.494 37.5 37.49A128.038 128.038 0 0 0 0 128c0 33.934 13.5 66.514 37.5 90.51C61.48 242.506 94.06 256 128 256s66.52-13.494 90.5-37.49c24-23.996 37.5-56.576 37.5-90.51 0-33.934-13.5-66.514-37.5-90.51C194.52 13.494 161.94 0 128 0Z"
        />
        <path
          fill="#FFF"
          d="M57.94 126.648c37.32-16.256 62.2-26.974 74.64-32.152 35.56-14.786 42.94-17.354 47.76-17.441 1.06-.017 3.42.245 4.96 1.49 1.28 1.05 1.64 2.47 1.82 3.467.16.996.38 3.266.2 5.038-1.92 20.24-10.26 69.356-14.5 92.026-1.78 9.592-5.32 12.808-8.74 13.122-7.44.684-13.08-4.912-20.28-9.63-11.26-7.386-17.62-11.982-28.56-19.188-12.64-8.328-4.44-12.906 2.76-20.386 1.88-1.958 34.64-31.748 35.26-34.45.08-.338.16-1.598-.6-2.262-.74-.666-1.84-.438-2.64-.258-1.14.256-19.12 12.152-54 35.686-5.1 3.508-9.72 5.218-13.88 5.128-4.56-.098-13.36-2.584-19.9-4.708-8-2.606-14.38-3.984-13.82-8.41.28-2.304 3.46-4.662 9.52-7.072Z"
        />
      </svg>
    ),
  },
  {
    type: "regular",
    name: "X/Twitter",
    idReadableName: "username",
    exampleUrl: (
      <p>
        x.com/<u>username</u>
      </p>
    ),
    allowedDomains: ["x.com", "www.x.com", "twitter.com", "www.twitter.com"],
    otherHosts: /^mobile\.(x|twitter)\.com$/i,
    logo: (
      <svg
        className="h-4 w-4"
        xmlns="http://www.w3.org/2000/svg"
        fill="none"
        viewBox="0 0 1200 1227"
      >
        <title>X</title>
        <path
          fill="black"
          d="M714.163 519.284 1160.89 0h-105.86L667.137 450.887 357.328 0H0l468.492 681.821L0 1226.37h105.866l409.625-476.152 327.181 476.152H1200L714.137 519.284h.026ZM569.165 687.828l-47.468-67.894-377.686-540.24h162.604l304.797 435.991 47.468 67.894 396.2 566.721H892.476L569.165 687.854v-.026Z"
        />
      </svg>
    ),
  },
  {
    type: "prefix",
    name: "XMPP",
    prefix: "xmpp:",
    idReadableName: "username@server",
    address: isXmppAddress,
    logo: (
      <svg
        className="h-5 w-5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <title>XMPP</title>
        <path d="M4 5h16v11H9l-5 4z" />
        <path d="M8 9.5h8M8 12.5h5" />
      </svg>
    ),
  },
  {
    type: "regular",
    name: "YouTube",
    idReadableName: "@handle",
    allowedDomains: ["youtube.com", "www.youtube.com"],
    otherHosts: /^m\.youtube\.com$/i,
    exampleUrl: (
      <p>
        youtube.com/<u>@handle</u>
      </p>
    ),
    logo: (
      <svg
        className="h-5 w-5"
        viewBox="0 0 256 180"
        xmlns="http://www.w3.org/2000/svg"
        preserveAspectRatio="xMidYMid"
      >
        <title>YouTube</title>
        <path
          d="M250.346 28.075A32.18 32.18 0 0 0 227.69 5.418C207.824 0 127.87 0 127.87 0S47.912.164 28.046 5.582A32.18 32.18 0 0 0 5.39 28.24c-6.009 35.298-8.34 89.084.165 122.97a32.18 32.18 0 0 0 22.656 22.657c19.866 5.418 99.822 5.418 99.822 5.418s79.955 0 99.82-5.418a32.18 32.18 0 0 0 22.657-22.657c6.338-35.348 8.291-89.1-.164-123.134Z"
          fill="red"
        />
        <path fill="#FFF" d="m102.421 128.06 66.328-38.418-66.328-38.418z" />
      </svg>
    ),
  },
  {
    type: "regular",
    name: "YouTube Music",
    idReadableName: "channelId",
    exampleUrl: (
      <p>
        music.youtube.com/channel/<u>channelId</u>
      </p>
    ),
    allowedDomains: ["music.youtube.com"],
    rootUrl: "music.youtube.com/channel",
    logo: (
      <svg
        className="h-5 w-5"
        xmlns="http://www.w3.org/2000/svg"
        xmlSpace="preserve"
        viewBox="0 0 192 192"
      >
        <title>YouTube Music</title>
        <path fill="none" d="M0 0h192v192H0z" />
        <circle cx="96" cy="96" r="88" fill="red" />
        <path
          fill="#FFF"
          d="M96 50.32c25.19 0 45.68 20.49 45.68 45.68S121.19 141.68 96 141.68 50.32 121.19 50.32 96 70.81 50.32 96 50.32m0-6.4c-28.76 0-52.08 23.32-52.08 52.08 0 28.76 23.32 52.08 52.08 52.08s52.08-23.32 52.08-52.08c0-28.76-23.32-52.08-52.08-52.08z"
        />
        <path fill="#FFF" d="m79 122 45-26-45-26z" />
      </svg>
    ),
  },
  {
    type: "genericLink",
    name: "Website",
    idReadableName: "example.com",
    logo: (
      <svg height="16" strokeLinejoin="round" viewBox="0 0 16 16" width="16">
        <title>Website</title>
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M10.268 14.0934C11.9051 13.4838 13.2303 12.2333 13.9384 10.6469C13.1192 10.7941 12.2138 10.9111 11.2469 10.9925C11.0336 12.2005 10.695 13.2621 10.268 14.0934ZM8 16C12.4183 16 16 12.4183 16 8C16 3.58172 12.4183 0 8 0C3.58172 0 0 3.58172 0 8C0 12.4183 3.58172 16 8 16ZM8.48347 14.4823C8.32384 14.494 8.16262 14.5 8 14.5C7.83738 14.5 7.67616 14.494 7.51654 14.4823C7.5132 14.4791 7.50984 14.4759 7.50647 14.4726C7.2415 14.2165 6.94578 13.7854 6.67032 13.1558C6.41594 12.5744 6.19979 11.8714 6.04101 11.0778C6.67605 11.1088 7.33104 11.125 8 11.125C8.66896 11.125 9.32395 11.1088 9.95899 11.0778C9.80021 11.8714 9.58406 12.5744 9.32968 13.1558C9.05422 13.7854 8.7585 14.2165 8.49353 14.4726C8.49016 14.4759 8.4868 14.4791 8.48347 14.4823ZM11.4187 9.72246C12.5137 9.62096 13.5116 9.47245 14.3724 9.28806C14.4561 8.87172 14.5 8.44099 14.5 8C14.5 7.55901 14.4561 7.12828 14.3724 6.71194C13.5116 6.52755 12.5137 6.37904 11.4187 6.27753C11.4719 6.83232 11.5 7.40867 11.5 8C11.5 8.59133 11.4719 9.16768 11.4187 9.72246ZM10.1525 6.18401C10.2157 6.75982 10.25 7.36805 10.25 8C10.25 8.63195 10.2157 9.24018 10.1525 9.81598C9.46123 9.85455 8.7409 9.875 8 9.875C7.25909 9.875 6.53877 9.85455 5.84749 9.81598C5.7843 9.24018 5.75 8.63195 5.75 8C5.75 7.36805 5.7843 6.75982 5.84749 6.18401C6.53877 6.14545 7.25909 6.125 8 6.125C8.74091 6.125 9.46123 6.14545 10.1525 6.18401ZM11.2469 5.00748C12.2138 5.08891 13.1191 5.20593 13.9384 5.35306C13.2303 3.7667 11.9051 2.51622 10.268 1.90662C10.695 2.73788 11.0336 3.79953 11.2469 5.00748ZM8.48347 1.51771C8.4868 1.52089 8.49016 1.52411 8.49353 1.52737C8.7585 1.78353 9.05422 2.21456 9.32968 2.84417C9.58406 3.42562 9.80021 4.12856 9.95899 4.92219C9.32395 4.89118 8.66896 4.875 8 4.875C7.33104 4.875 6.67605 4.89118 6.04101 4.92219C6.19978 4.12856 6.41594 3.42562 6.67032 2.84417C6.94578 2.21456 7.2415 1.78353 7.50647 1.52737C7.50984 1.52411 7.51319 1.52089 7.51653 1.51771C7.67615 1.50597 7.83738 1.5 8 1.5C8.16262 1.5 8.32384 1.50597 8.48347 1.51771ZM5.73202 1.90663C4.0949 2.51622 2.76975 3.7667 2.06159 5.35306C2.88085 5.20593 3.78617 5.08891 4.75309 5.00748C4.96639 3.79953 5.30497 2.73788 5.73202 1.90663ZM4.58133 6.27753C3.48633 6.37904 2.48837 6.52755 1.62761 6.71194C1.54392 7.12828 1.5 7.55901 1.5 8C1.5 8.44099 1.54392 8.87172 1.62761 9.28806C2.48837 9.47245 3.48633 9.62096 4.58133 9.72246C4.52807 9.16768 4.5 8.59133 4.5 8C4.5 7.40867 4.52807 6.83232 4.58133 6.27753ZM4.75309 10.9925C3.78617 10.9111 2.88085 10.7941 2.06159 10.6469C2.76975 12.2333 4.0949 13.4838 5.73202 14.0934C5.30497 13.2621 4.96639 12.2005 4.75309 10.9925Z"
          fill="currentColor"
        ></path>
      </svg>
    ),
  },
] as const satisfies (
  | RegularSocial
  | PrefixedSocial
  | GenericLink
  | Email
  | AtHn
)[];

type RegularSocial = {
  type: "regular";
  name: string;
  logo: React.JSX.Element;
  allowedDomains: string[];
  exampleUrl: React.JSX.Element;
  idReadableName: string;
  rootUrl?: string;
  // Hosts a pasted link to a profile may have besides allowedDomains, read as
  // allowedDomains[0] when stripping it (never accepted as a link's own host).
  otherHosts?: RegExp;
};

type PrefixedSocial = {
  type: "prefix";
  name: string;
  prefix: string;
  idReadableName: string;
  logo: React.JSX.Element;
  exampleUrl?: React.JSX.Element;
  // An address, not a link: shown as text to copy, kept only if valid.
  address?: (bare: string) => boolean;
};

type AtHn = {
  type: "at.hn";
  name: "at.hn";
  logo: React.JSX.Element;
  allowedDomains: string[];
};

type GenericLink = {
  type: "genericLink";
  name: "Website";
  idReadableName: string;
  logo: React.JSX.Element;
};

type Email = {
  type: "email";
  name: "Email";
  idReadableName: string;
  logo: React.JSX.Element;
};
