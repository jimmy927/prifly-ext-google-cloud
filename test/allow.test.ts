import { afterEach, describe, expect, test } from "bun:test";
import { allowFor } from "../write";
import { json } from "./google-fake";
import { cleanUp, setup } from "./harness";

afterEach(cleanUp);

describe("allowFor", () => {
  test("scope is the API host and method; known kinds get a plain label", () => {
    const enabling = { scope: "serviceusage.googleapis.com POST", label: "enabling APIs" };
    expect(
      allowFor("POST", "https://serviceusage.googleapis.com/v1/projects/p/services:batchEnable"),
    ).toEqual(enabling);
    expect(
      allowFor(
        "POST",
        "https://serviceusage.googleapis.com/v1/projects/p/services/dns.googleapis.com:enable",
      ),
    ).toEqual(enabling);
    expect(allowFor("POST", "https://cloudresourcemanager.googleapis.com/v3/projects")).toEqual({
      scope: "cloudresourcemanager.googleapis.com POST",
      label: "creating projects",
    });
    expect(
      allowFor("POST", "https://dns.googleapis.com/dns/v1/projects/p/managedZones/z/changes"),
    ).toEqual({ scope: "dns.googleapis.com POST", label: "changing DNS records" });
    for (const method of ["POST", "PATCH", "PUT"]) {
      expect(
        allowFor(method, "https://run.googleapis.com/v2/projects/p/locations/l/services/s"),
      ).toEqual({ scope: `run.googleapis.com ${method}`, label: "deploying to Cloud Run" });
    }
  });

  test("other hosts and other paths get a general label", () => {
    expect(allowFor("PATCH", "https://compute.googleapis.com/compute/v1/projects/p/x")).toEqual({
      scope: "compute.googleapis.com PATCH",
      label: "PATCH changes in compute.googleapis.com",
    });
    // Disabling is not "enabling APIs".
    expect(
      allowFor("POST", "https://serviceusage.googleapis.com/v1/projects/p/services/x:disable")
        ?.label,
    ).toBe("POST changes in serviceusage.googleapis.com");
    expect(allowFor("POST", "https://cloudresourcemanager.googleapis.com/v3/folders")?.label).toBe(
      "POST changes in cloudresourcemanager.googleapis.com",
    );
  });

  test("never offered for deletes, IAM, keys, billing, secrets, KMS or a bad URL", () => {
    const never: [string, string][] = [
      ["DELETE", "https://dns.googleapis.com/dns/v1/projects/p/managedZones/z"],
      ["POST", "https://iam.googleapis.com/v1/projects/p/serviceAccounts"],
      ["POST", "https://cloudresourcemanager.googleapis.com/v3/projects/p:setIamPolicy"],
      ["POST", "https://run.googleapis.com/v2/projects/p/locations/l/services/s:setIamPolicy"],
      [
        "POST",
        "https://iam.googleapis.com/v1/projects/p/serviceAccounts/a@p.iam.gserviceaccount.com/keys",
      ],
      ["POST", "https://example.googleapis.com/v1/projects/p/serviceAccounts/a/keys:upload"],
      ["POST", "https://cloudbilling.googleapis.com/v1/projects/p/billingInfo"],
      ["PUT", "https://cloudbilling.googleapis.com/v1/projects/p/billingInfo"],
      ["POST", "https://secretmanager.googleapis.com/v1/projects/p/secrets"],
      ["POST", "https://cloudkms.googleapis.com/v1/projects/p/locations/l/keyRings"],
      ["POST", "not a url"],
    ];
    for (const [method, url] of never) {
      expect([method, url, allowFor(method, url)]).toEqual([method, url, undefined]);
    }
  });
});

describe("confirmedSend offers Always allow", () => {
  const routes = [{ url: /.*/, answer: () => json({ name: "operations/x.DONE", done: true }) }];

  test("passes allow when the host lists confirm-allow", async () => {
    const { fake } = setup(routes, { features: ["settings", "confirm", "confirm-allow"] });
    await fake.callTool("gcloud_enable_api", { service: "dns" });
    expect(fake.confirms[0]).toMatchObject({
      allow: { scope: "serviceusage.googleapis.com POST", label: "enabling APIs" },
    });
  });

  test("passes no allow without the feature, or with no features at all", async () => {
    for (const features of [["settings", "confirm"], []]) {
      const { fake } = setup(routes, { features });
      await fake.callTool("gcloud_enable_api", { service: "dns" });
      expect(fake.confirms).toHaveLength(1);
      expect("allow" in (fake.confirms[0] ?? {})).toBe(false);
    }
  });

  test("a disable shares the scope but carries a general label", async () => {
    const { fake } = setup(routes, { features: ["confirm", "confirm-allow"] });
    await fake.callTool("gcloud_enable_api", { service: "dns", disable: true });
    expect(fake.confirms[0]).toMatchObject({
      allow: { label: "POST changes in serviceusage.googleapis.com" },
    });
  });
});
