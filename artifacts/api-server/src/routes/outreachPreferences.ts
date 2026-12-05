import { Router } from "express";
import express from "express";
import { applyOutreachPreference } from "../lib/outreachDelivery";

const router = Router();
const page = (body: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Message choices</title></head><body style="font:18px/1.6 system-ui;max-width:640px;margin:48px auto;padding:20px"><h1>Message choices</h1>${body}</body></html>`;

router.get("/public/outreach-preferences/:token", async (req, res) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  res.send(page(`<p>This stops marketing messages on this channel. It does not remove a phone number or email used for schedule changes.</p><form method="post"><button type="submit" data-testid="button-unsubscribe" style="padding:14px 18px;font:inherit">Unsubscribe</button></form>`));
});

router.post("/public/outreach-preferences/:token", express.urlencoded({ extended: false }), async (req, res) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  try {
    const message = await applyOutreachPreference(req.params.token);
    res.send(page(`<p data-testid="text-unsubscribed">${message}</p>`));
  } catch (error) {
    const message = error instanceof Error ? error.message : "This link is not valid.";
    res.status(400).send(page(`<p>${message}</p>`));
  }
});

export default router;
