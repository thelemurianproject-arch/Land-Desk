# Land Desk: Aboriginal Land Management

A web app for the land acquisition team. It runs on Netlify and stores its data in the Airtable base "Land aquisition co.".

## Who sees what
- **Callers** see only the Dial Queue (leads that are READY right now) and the scripts. They never see prices, offers, CLT scores, buyer data, exit plans or manager notes. The server enforces this, not just the screen.
- **Manager** (uverseuniversity@gmail.com) sees everything: Dashboard, Hot Leads, Leads (edit and add), Owners (DNC checks), Buyers & matches, Lead Sources & weekly scan log, and Users.

## Safety rules built in
- A lead can be called only when Airtable's Dial Status = READY. That requires DNC status Clear, no opt-out, fewer than 6 attempts, no future callback, and 8am to 9pm Eastern.
- "Asked not to be called" immediately opts the owner out for good.
- New owners start as DNC "Not checked". Only the manager can mark them Clear.

## Setup (one time)
1. **Environment variables** (Netlify → project → Project configuration → Environment variables):
   - `AIRTABLE_TOKEN` (secret). Create it at airtable.com/create/tokens with these scopes: data.records:read, data.records:write, schema.bases:read. Access: base "Land aquisition co.".
   - The following are already set: AIRTABLE_BASE_ID, MANAGER_EMAIL, COMPANY_NAME, CALLBACK_NUMBER.
2. **Logins**: Netlify → project → Identity → Enable. Set Registration to **Invite only**, then invite yourself first and each caller after that.
3. **Visibility**: Project configuration → General → Visitor access → set to Public, so callers can reach the login page.

## Develop
```
npm install
npm run build     # bundles src/app.js -> public/app.js
npm test          # API security/logic tests (see test/)
```
