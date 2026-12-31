import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const marketing = readFileSync(new URL("../src/pages/marketing.tsx", import.meta.url), "utf8");
const templatesPage = readFileSync(new URL("../src/pages/templates.tsx", import.meta.url), "utf8");
const templates = readFileSync(new URL("../src/components/marketing/TemplatesPanel.tsx", import.meta.url), "utf8");
const nav = readFileSync(new URL("../src/components/layout/navConfig.ts", import.meta.url), "utf8");
const settings = readFileSync(new URL("../src/pages/settings.tsx", import.meta.url), "utf8");
const broadcast = readFileSync(new URL("../src/components/marketing/BroadcastPanel.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");

describe("Growth templates sidebar page", () => {
  it("puts SMS and email templates on their own Growth sidebar page", () => {
    expect(nav).toContain("{ name: 'Growth', href: '/growth'");
    expect(nav).toContain("{ name: 'Templates', href: '/templates'");
    expect(nav).toContain("{ name: 'Reviews',   href: '/reviews'");
    expect(nav).toContain("{ name: 'Website Forms', href: '/website-forms'");
    expect(app).toContain('path="/templates"');
    expect(templatesPage).toContain("<TemplatesPanel />");
    expect(templatesPage).toContain(">Templates</h1>");
    expect(marketing).not.toContain('data-testid="tab-templates"');
    expect(marketing).not.toContain("<TemplatesPanel />");
    expect(marketing).toContain(">Growth</h1>");
    expect(marketing).toContain("setLocation('/templates')");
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

  it("moves communication templates off Settings and points Broadcast at Templates", () => {
    expect(settings).not.toContain("CommunicationTemplateManager");
    expect(settings).toContain("link-growth-templates");
    expect(settings).toContain("setLocation('/templates')");
    expect(settings).not.toContain("/growth?tab=templates");
    expect(broadcast).toContain("Edit, duplicate, and test templates on Templates in the Growth sidebar.");
    expect(broadcast).not.toContain("Templates tab");
  });
});
