# Google Sheets sync setup

The dashboard now has a secure sync path, but it stays inactive until these one-time setup steps are completed.

## 1. Attach the receiver to your spreadsheet

1. Open the Google spreadsheet that should store the dashboard data.
2. Open **Extensions -> Apps Script**.
3. Replace the editor contents with the code from [Code.gs](Code.gs).
4. Save the project.

## 2. Create a private sync token

1. Generate a random secret of at least 24 characters (a password manager can generate one).
2. In Apps Script, select the function `setSyncToken`.
3. Click **Run** and enter the token as the function argument if prompted by the editor. If the editor does not offer arguments, temporarily add a one-time wrapper such as `function initialize(){ setSyncToken('YOUR_RANDOM_SECRET'); }`, run it once, then delete the wrapper and save.
4. Do not share this token or put it in the website code.

## 3. Deploy the Apps Script web app

1. Click **Deploy -> New deployment**.
2. Select **Web app**.
3. Set **Execute as** to **Me**.
4. Set access to **Anyone** (the endpoint still checks the private token).
5. Deploy and copy the Web app URL ending in `/exec`.

## 4. Add two Cloudflare Worker secrets

In the Cloudflare dashboard, open the `makerworld-likes` Worker and add these secrets:

- `SHEETS_WEB_APP_URL` = the Apps Script Web app URL.
- `SHEETS_SYNC_TOKEN` = the same private token from step 2.

Do not put either value in GitHub or the public website.

## 5. Publish the updated code

Deploy the updated Worker from the `data-integrity-and-sheets` branch, then publish the GitHub Pages changes from that branch (or merge the branch into `main` after reviewing it).

After deployment, press **Refresh data** on the dashboard. The status line will report whether Google Sheets sync succeeded.

## Spreadsheet tabs created by the integration

- `API_Models`: latest complete model list (replaced on each new snapshot).
- `API_History`: one row per unique snapshot, for tracking growth over time.
- `API_Raw`: full request payload, split into chunks so it is not silently truncated.

Existing spreadsheet tabs are not deleted or overwritten.
