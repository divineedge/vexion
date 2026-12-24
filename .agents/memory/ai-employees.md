---
name: AI employees
description: AI employees are users with no staff login. Area access starts off. Provider keys stay on the server for that business.
---

An AI employee is a user with role `ai_employee`. They do not get a password or a staff session. Office routes stay closed for that role. The only work path checks that employee's own grants.

**Why:** A staff session would reach routes that only check "someone in the business is signed in," which is a back door around area limits. Shared role defaults that start on would give a new employee access they were not given.

**How to apply:** Keep new employees at no access until the owner turns on an area. View and edit use the existing office permission keys and external-access scopes. A view grant cannot edit. One area cannot open another. Do not read tenant-wide `rolePermissions` as a substitute for that employee's grants. Do not route the employee through an external connection credential.

Provider API keys are encrypted per business and are never returned to the client. If that business has no enabled provider, the employee cannot call out. Do not send the key in the URL, the response, or an error.

Write creates a draft customer, job, job price, invoice, or estimate. The draft uses the same fields as the live record, but it is not a live row until an admin approves it, unless the company turned automatic add on. Portal and customer-facing views must not treat a pending draft as a real record. Read stays view only.

An AI employee has a display name and a job role from the existing staff role list. The security role stays `ai_employee`. The job role is a label only. It does not grant staff login, office permissions, or code access.

Staff can chat with an AI employee about jobs, notes, or the schedule. Every call is wrapped in a server-side wall: the model never receives source, keys, or admin tools, and a question that asks for those is refused before the provider is called.

The AI Employees Hub is for the owner and office admin. Roster uses `users` plus `ai_employee_grants`. Draft customers and quotes stay on `ai_employee_drafts` until Approve and Convert. Pending drafts show on the admin dashboard Needs Action list and the Tasks AI drafts tab so staff know a record still needs to be added. Drafts do not live in Settings. Playbooks live on `ai_employee_sops`. Missing-rule and I'm-lost questions live on `ai_employee_notifications`. Do not create a second employees, drafts, or customers table for the hub. The AI still has no code access.
