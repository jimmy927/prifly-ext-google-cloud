/**
 * The one road for a call that changes something in Google Cloud: every
 * non-GET request a tool makes goes through `confirmedSend`, which shows the
 * reader a confirm card (`api.confirm`) and sends nothing unless they press
 * Confirm. The card reads top down: one plain sentence (`summary`), what is
 * being changed in plain text (`content`), and only under a closed "Details"
 * toggle the request itself (`details`: method, URL, JSON body).
 *
 * For safe kinds of writes the card also offers "Always allow" (`allow`, see
 * `allowFor`): once the reader clicks it, later writes of the same kind in the
 * session run with no card. Only offered when the host lists "confirm-allow"
 * in `api.features`; deletes, IAM, keys, billing, secrets and KMS never offer it.
 */

import type { ConfirmSpec } from "@prifly/extension-api";
import { type GoogleCall, gsend, type Method, type Result, type Sent } from "./google";
import type { Ready } from "./tools-common";

export const CANCELLED = "Not done: you cancelled";

export const NO_CONFIRM =
  "Not done: this prifly cannot show a confirm card, so the extension makes no changes. Update prifly.";

export type Write = {
  method: Exclude<Method, "GET">;
  url: string;
  body?: unknown;
  /** For `x-goog-user-project`. */
  project?: string;
  /** The card's title, a few words: "Add a DNS record". */
  title: string;
  /** One plain sentence, no URL or JSON: "Add an A record for www.example.com. pointing to 1.2.3.4 in zone example." */
  summary: string;
  /** The human part in plain text: the record, the API or the resource being changed. */
  content?: string;
};

/**
 * `ConfirmSpec.allow` is in prifly's contract but not yet in the pinned
 * @prifly/extension-api (v0.7.0): widened here until the dependency has it.
 */
export type Allow = { scope: string; label: string };
type AllowableConfirmSpec = ConfirmSpec & { allow?: Allow };

const NEVER_ALLOWED_HOSTS = new Set([
  "iam.googleapis.com",
  "cloudbilling.googleapis.com",
  "secretmanager.googleapis.com",
  "cloudkms.googleapis.com",
]);

/**
 * The "Always allow" offer for a write, or undefined when it must always be
 * confirmed. The scope is `<API host> <METHOD>`, plus a kind name ("enable", "deploy") for a known kind of write so it is never broader than its label; the label says in plain words
 * what the reader is allowing. Never offered for DELETE, IAM, IAM policies,
 * service account keys, billing, secrets, KMS or a URL that cannot be parsed.
 */
export function allowFor(method: string, url: string): Allow | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const verb = method.toUpperCase();
  const host = parsed.hostname.toLowerCase();
  let path: string;
  try {
    path = decodeURIComponent(parsed.pathname).toLowerCase();
  } catch {
    // A malformed escape: never offered.
    return undefined;
  }
  if (verb === "DELETE" || NEVER_ALLOWED_HOSTS.has(host)) return undefined;
  if (path.includes(":setiampolicy")) return undefined;
  if (path.includes("serviceaccounts") && path.includes("/keys")) return undefined;
  const base = `${host} ${verb}`;
  const kind = knownKind(host, verb, path);
  return kind === undefined
    ? { scope: base, label: `${verb} changes in ${host}` }
    : { scope: `${base} ${kind.name}`, label: kind.label };
}

/**
 * A known kind of write: its name goes into the scope, so the scope is never
 * broader than the label ("enabling APIs" must not allow disabling them).
 */
function knownKind(
  host: string,
  verb: string,
  path: string,
): { name: string; label: string } | undefined {
  if (
    host === "serviceusage.googleapis.com" &&
    verb === "POST" &&
    /:(batchenable|enable)$/.test(path)
  )
    return { name: "enable", label: "enabling APIs" };
  if (host === "cloudresourcemanager.googleapis.com" && verb === "POST" && /\/projects$/.test(path))
    return { name: "create-project", label: "creating projects" };
  if (
    host === "dns.googleapis.com" &&
    verb === "POST" &&
    /\/managedzones\/[^/]+\/changes$/.test(path)
  )
    return { name: "change", label: "changing DNS records" };
  // Cloud Run services only: v2 creates with POST and updates with PATCH, v1 (Knative) replaces with PUT.
  if (
    host === "run.googleapis.com" &&
    ["POST", "PATCH", "PUT"].includes(verb) &&
    /^\/(v2\/projects\/[^/]+\/locations\/[^/]+|apis\/serving\.knative\.dev\/v1\/namespaces\/[^/]+)\/services(\/[^/:]+)?$/.test(
      path,
    )
  )
    return { name: "deploy", label: "deploying to Cloud Run" };
  return undefined;
}

/** The card's Details block: exactly the request that goes out. */
export function requestText(method: string, url: string, body: unknown): string {
  const head = `${method} ${url}`;
  return body === undefined ? head : `${head}\n\n${JSON.stringify(body, null, 2)}`;
}

/**
 * Ask the reader, then send. `{ cancelled }` carries the sentence for the
 * session when nothing was sent.
 */
export async function confirmedSend(
  ready: Ready,
  write: Write,
): Promise<Result<Sent> | { cancelled: string }> {
  const confirm = ready.api.confirm;
  if (confirm === undefined) return { cancelled: NO_CONFIRM };
  const allow = ready.api.features?.includes("confirm-allow")
    ? allowFor(write.method, write.url)
    : undefined;
  let yes: boolean;
  try {
    yes = await confirm({
      title: write.title,
      summary: write.summary,
      ...(write.content === undefined ? {} : { content: write.content }),
      details: requestText(write.method, write.url, write.body),
      ...(allow === undefined ? {} : { allow }),
    } satisfies AllowableConfirmSpec);
  } catch (error) {
    // No answer from the card is no consent: nothing is sent, and the session is told why.
    const message = error instanceof Error ? error.message : String(error);
    ready.api.log("confirm_failed", { method: write.method, url: write.url, message });
    return { cancelled: `Not done: the confirm card could not be shown (${message})` };
  }
  if (!yes) {
    ready.api.log("write_cancelled", { method: write.method, url: write.url });
    return { cancelled: CANCELLED };
  }
  ready.api.log("write", { method: write.method, url: write.url });
  const call: GoogleCall = {
    method: write.method,
    ...(write.body === undefined ? {} : { body: write.body }),
    ...(write.project === undefined ? {} : { project: write.project }),
  };
  return await gsend(ready.connections, ready.connection, write.url, call);
}
