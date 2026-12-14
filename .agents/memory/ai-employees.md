---
name: AI employees
description: AI employees are users with no staff login. Area access starts off. Provider keys stay on the server for that business.
---

An AI employee is a user with role `ai_employee`. They do not get a password or a staff session. Office routes stay closed for that role. The only work path checks that employee's own grants.

**Why:** A staff session would reach routes that only check "someone in the business is signed in," which is a back door around area limits. Shared role defaults that start on would give a new employee access they were not given.

**How to apply:** Keep new employees at no access until the owner turns on an area. View and edit use the existing office permission keys and external-access scopes. A view grant cannot edit. One area cannot open another. Do not read tenant-wide `rolePermissions` as a substitute for that employee's grants. Do not route the employee through an external connection credential.

Provider API keys are encrypted per business and are never returned to the client. If that business has no enabled provider, the employee cannot call out. Do not send the key in the URL, the response, or an error.
