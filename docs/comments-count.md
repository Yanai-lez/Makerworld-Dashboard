# Comments count

What the dashboard shows in the comments column: top-level comments plus ratings written by other people on the model page.
Replies are not counted.

Why not the API `comments` field: api.sh `comments` (and `comment_count`) counts comments plus replies to comments and
leaves out ratings. Verified against two models (api.sh /model/comments, kind=all):

| Model | API comment_count | Items (kind=all `total`) | Notes |
|---|---|---|---|
| Custom Name Keychain Generator v1 | 2 | 3 | 1 comment + 2 ratings; the API 2 is 1 comment + 1 reply |
| Infinity Cube Fidget | 0 | 1 | 1 rating with 2 replies, no comment |

How it is counted: `GET /model/comments?id=<id>&kind=all&limit=1` returns `total`, the number of top-level comments plus
ratings. One credit per model.

Two refresh buttons:

- **Refresh** loads the profile and the model list. It never recounts comments and shows the last saved count with its date.
- **Full refresh** also counts every model (one credit each, about 27), keeps the result in the Worker cache for 7 days
  and sends it to the Google Sheets tab `API_Comments`. The Worker allows it at most once per 30 minutes.

Unknown stays unknown: a model whose call failed is blank (not 0). Before the first full refresh the column is empty.

Known limit: a top-level comment written by the account owner is counted too (replies are not).

Google Sheets: the Apps Script (`google-sheets/Code.gs`) must be redeployed once so it accepts `action: "comments"`.
It writes only the new `API_Comments` tab; the four existing API_* tabs are untouched.
