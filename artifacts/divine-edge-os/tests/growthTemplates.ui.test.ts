import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const marketing = readFileSync(new URL("../src/pages/marketing.tsx", import.meta.url), "utf8");
const templates = readFileSync(new URL("../src/components/marketing/TemplatesPanel.tsx", import.meta.url), "utf8");
const nav = readFileSync(new URL("../src/components/layout/navConfig.ts", import.meta.url), "utf8");
const settings = readFileSync(new URL("../src/pages/settings.tsx", import.meta.url), "utf8");
const broadcast = readFileSync(new URL("../src/components/marketing/BroadcastPanel.tsx", import.meta.url), "utf8");

describe("Growth templates tab", () => {
  it("puts SMS and email templates on the Growth page", () => {
    expect(nav).toContain("{ name: 'Growth', href: '/growth'");
    expect(marketing).toContain('data-testid="tab-templates"');
    expect(marketing).toContain("<TemplatesPanel />");
    expect(marketing).toContain(">Growth</h1>");
  });

  it("lets the owner edit, duplicate, and test templates", () => {
    expect(templates).toContain("button-edit-template-");
    expect(templates).toContain("button-duplicate-template-");
    expect(templates).toContain("button-run-template-test");
    expect(templates).toContain("/duplicate");
    expect(templates).toContain("/test");
    expect(templates).toContain("broadcast-templates");
    expect(templates).toContain("communication-templates");
  });

  it("moves communication templates off Settings and points Broadcast at the Templates tab", () => {
    expect(settings).not.toContain("CommunicationTemplateManager");
    expect(settings).toContain("link-growth-templates");
    expect(broadcast).toContain("Edit, duplicate, and test templates on the Templates tab.");
  });
});
