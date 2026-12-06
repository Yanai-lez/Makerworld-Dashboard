# חיבור MakerWorld Dashboard ל-Google Sheets

> **סטטוס:** הקוד נבדק רק מול סימולציה של Apps Script (בדיקות אוטומטיות). הוא **לא נבדק מול חשבון Google, גיליון או Worker אמיתיים**.

## איך זה עובד
1. האתר טוען נתונים מה-Worker ואחרי טעינה מוצלחת שולח `POST /sync` **בלי שום נתונים**.
2. ה-Worker בונה בעצמו את המטען מהנתונים המאומתים שלו (מהמטמון, בלי קריאה מחויבת נוספת ל-api.sh) ושולח ל-Apps Script עם הטוקן הסודי.
3. Apps Script כותב **רק** ללשוניות `API_Models`, `API_History`, `API_Raw`, `API_Model_History`. לשוניות אחרות בגיליון לא נקראות ולא משתנות.
4. סנכרון מתבצע רק כשמישהו פותח או מרענן את הדשבורד. אין סנכרון מתוזמן.

## `API_Model_History` (יומן לפי מודל)
בפורמט ארוך, כמו `History_Log` הקיים. הוא **רושם שינויים בלבד**: שורה כשמודל נראה לראשונה (`first_seen`), ואחר כך רק כשאחד המספרים שלו (לייקים, הורדות, הדפסות, Boosts, אוספים, תגובות) השתנה (`changed`). כך אפשר לעקוב אחרי מודל בודד לאורך זמן בלי עשרות אלפי שורות.

## השוואה לגיליון הקיים (קריאה בלבד)
`node scripts/compare-sheet-baseline.mjs models_data.csv models.json`
- `models_data.csv`: ייצוא של הלשונית `Models_Data`. `models.json`: התשובה של `GET /models` מה-Worker.
- הסקריפט רק קורא שני קבצים מקומיים ומדפיס טבלת הפרשים לכל מודל. הוא לא נוגע בגיליון.

## מה נמצא בייצוא של הגיליון הקיים (נבדק בחישוב)
- שלוש הלשוניות (`Models_Data`, `Raw_Backup`, `History_Log`) עקביות זו עם זו: 27 מודלים, אותם מספרים, סכומים 651 לייקים / 1,730 הורדות / 1,152 הדפסות / 25 Boosts.
- זהו צילום קפוא: `History_Log` מסמן אותו "Baseline Snapshot (CSV Import)... לא נמשך מ-API חי", ואין בו תאריך מדידה. אין בגיליון מזהי מודל (כתוב "חסר - להזנה"), תגובות, אוספים או נתוני פרופיל.
- שורת הסיכום "ממוצע" ב-`Models_Data` (0.6659) היא יחס מצטבר (הדפסות/הורדות), לא ממוצע של יחסי המודלים (0.8292).
- ב-`History_Log` יש שורה אחרונה זרה בפורמט של `Raw_Backup` (`api,Filament cartridge,...`).
- התגיות בגיליון איבדו את גבולות התגיות. הסנכרון שומר אותן מופרדות ב-` | `.

- צילום שכבר נשמר (אותו `snapshot_id`) לא משנה כלום.
- צילום ישן יותר מהאחרון שנשמר נרשם בהיסטוריה אבל לא דורס את `API_Models`.
- אם לשונית `API_*` קיימת עם כותרות אחרות, לא נכתב דבר (`header_mismatch`).
- הטוקן לא נשמר בגיליון, גם לא ב-`API_Raw`.
- ערך לא ידוע נשאר ריק. הוא לא נכתב כ-0.
- סכומי מודלים בהיסטוריה: `*_sum` = סכום הערכים הידועים בלבד, ו-`*_missing` = מספר המודלים בלי ערך.

## הגיליון הרשמי (מקור אמת יחיד)
- שם: `MakerWorld Analytics - Working Sheet`, מזהה `1yLffsqJxYjy1aYYd5ar309EtkgwKE_imMBu-pNE1lVE` (Google Sheet מקורי). Apps Script צריך להיות מחובר **לגיליון הזה בלבד**. העותקים הישנים (XLSX ו-Sheets) לא בשימוש.
- לשוניות: `Dashboard`, `Models_Data` (CSV baseline), `Raw_Backup` ו-`History_Log` (היסטוריה קפואה, מוגנות באזהרה), `API_Models` (נכתבת רק ע"י הסנכרון, 20 כותרות זהות ל-`MODEL_HEADERS`), `Models_View`, `Formula_Notes`.
- `Models_View` מתאים כל דגם לפי `model_id` (עמודה C) מול `API_Models`. אם הדגם קיים שם, הלייקים/הורדות/הדפסות/Boosts נלקחים ממנו (API חי), אחרת מה-CSV baseline. ה-Dashboard קורא רק מ-`Models_View`. ערך חסר נשאר ריק, לא 0.
- `API_History`, `API_Raw`, `API_Model_History` ייווצרו אוטומטית בסנכרון הראשון. אין להוסיף ידנית לשוניות `API_*` עם כותרות אחרות.
- **לא הורץ `/sync` מול הגיליון הזה.** המילוי של `API_Models` והצגתו בדשבורד נבדקו רק בסימולציה, לא בסנכרון אמיתי.

## התקנה (פעולות שדורשות את חשבון Google ו-Cloudflare שלך)
1. **Apps Script:** פותחים את הגיליון הרשמי → Extensions → Apps Script. מוחקים את התוכן ומדביקים את `google-sheets/Code.gs` במלואו → Save. (הפרויקט חייב להיות מקושר לגיליון: נפתח מתוך הגיליון, לא מ-script.google.com.)
2. **טוקן (בלי להקליד אותו בשום מקום):** בתפריט הפונקציות בוחרים `createSyncToken` → Run → מאשרים הרשאות (Review permissions → חשבון Google → Advanced → Go to project → Allow). הטוקן נוצר בתוך Apps Script, נשמר ב-Script Properties ומוצג פעם אחת ב-Execution log. מעתיקים אותו ישירות לשלב 4 ולא משתפים אותו בצ'אט. הרצה חוזרת מחליפה את הטוקן.
3. **פריסה:** Deploy → New deployment → סוג Web app. Execute as: **Me**. Who has access: **Anyone**. Deploy → מעתיקים את ה-Web app URL שמסתיים ב-`/exec`.
4. **Secrets ב-Cloudflare** (Workers & Pages → `makerworld-likes` → Settings → Variables and Secrets → Add, סוג Secret): `SHEETS_WEB_APP_URL` (כתובת `/exec`) ו-`SHEETS_SYNC_TOKEN` (הטוקן משלב 2). או `npx wrangler secret put SHEETS_SYNC_TOKEN` מתוך `worker/`.
5. פריסת ה-Worker מ-`main` (workflow `deploy-worker.yml` ידני, או `npx wrangler deploy` מתוך `worker/`), **רק אחרי אישור**.
6. אחרי כל שינוי ב-`Code.gs`: Deploy → Manage deployments → Edit → New version (אחרת ה-`/exec` ממשיך להריץ את הגרסה הישנה).

## בדיקה ראשונה (ידנית)
אחרי הפריסה מרעננים את הדשבורד. בשורת הסטטוס אמורה להופיע הודעת סנכרון. אם מופיע `sheets_write_failed` ליד `unauthorized`, הטוקן ב-Cloudflare שונה מזה שב-Apps Script.

## בטיחות הסנכרון בגיליון הרשמי
- אין צורך בעותק בדיקה. הסנכרון כותב **רק** ללשוניות `API_*` (`API_Models`, `API_History`, `API_Raw`, `API_Model_History`). `Dashboard`, `Models_Data`, `Models_View`, `Raw_Backup` ו-`History_Log` לא נקראות ולא נכתבות על ידו.
- אם הכותרות של לשונית `API_*` שונות, לא נכתב דבר (`header_mismatch`). צילום שכבר נשמר לא משנה כלום.
- הארכיון המקורי של הגיליון נשאר בלי שינוי, ואין ליצור עותקים נוספים.

## מה נבדק בפועל בסביבה (4.12.2026, דרך Cloudflare API, קריאה בלבד)
- ב-Worker `makerworld-likes` קיימים `API_KEY`, `SHEETS_SYNC_TOKEN`, `SHEETS_WEB_APP_URL` (secrets) ו-`ALLOWED_ORIGINS`, `MW_USER`. אי אפשר לקרוא ערכי secrets, ולכן לא נבדק שהכתובת והטוקן **נכונים**, רק שהם קיימים.
- הקוד הפרוס זהה ל-`worker/src/index.js` ב-`main` (השוואת bundle מנורמל; ההבדל היחיד הוא הערת sourcemap). יומן השינויים לפי מודל (`API_Model_History`) נכתב ב-`Code.gs` ולא ב-Worker, ולכן אין צורך בפריסה מחדש של ה-Worker.
- פריסת Apps Script בגיליון ופעולת `/sync` בפועל: לא נבדקו.

## סדר הפעלה (אחרי אישור)
1. בגיליון הרשמי `1yLffsqJxYjy1aYYd5ar309EtkgwKE_imMBu-pNE1lVE`: Extensions → Apps Script, להדביק `Code.gs`, להגדיר טוקן, Deploy → Web app, להעתיק את כתובת `/exec`.
2. להגדיר ב-Worker את `SHEETS_WEB_APP_URL` ו-`SHEETS_SYNC_TOKEN`.
3. לרענן את הדשבורד פעם אחת: אמורות להיווצר `API_History`, `API_Raw`, `API_Model_History` ולהתמלא `API_Models`. אז `Models_View` יעבור ל"API חי" בדגמים שקיימים ב-`API_Models`.

## ידוע, נבדק ומטופל (5.12.2026)
- **כפילות צילומים:** ב-5.12.2026 בשעה 22:18 (שעון ישראל) נרשמו 3 צילומים תוך 15 שניות, כולם `upstream_cached = FALSE` (כלומר 3 שליפות מלאות ב-api.sh). הסיבה: בקשות מקבילות כשהמטמון ריק (למשל כמה טאבים) שלפו כל אחת בנפרד. תוקן ב-Worker (`shareInflight`: בקשות מקבילות חולקות שליפה אחת) ונבדק בסימולציה, אבל התיקון **לא פרוס עדיין**. שלוש השורות ב-`API_History` נשארו כפי שהן (לא נמחקו).
- **אזור זמן:** חותמות הזמן ב-`API_*` נכתבות בשעון של הגיליון, כרגע `America/Los_Angeles` (כלומר 10 שעות אחורה משעון ישראל). שינוי אזור הזמן לא ממיר שורות קיימות, ולכן לא שיניתי אותו. שורת הסטטוס בדשבורד (`A2`) מציינת "שעון הגיליון".
- **דגם חדש ב-API:** `Models_View` משורה 30 מכיל נוסחאות spill בלבד (FILTER על `API_Models` לפי מזהים שאינם ב-`B3:B29`), ולכן אין הגבלה על מספר הדגמים החדשים. טווחי הדשבורד פתוחים (`3:Q` וכו'), ואין עוד שורת סיכום בשורה 63. המדדים, תאריך היצירה והתגיות לדגם חדש באים רק מה-API (התגיות גולמיות), ו-`review_flags` מציין שהדגם חדש. נבדק בגיליון זמני עם 3 דגמים מדומים (מזהים, ציון, יחס, דירוג וחודש תקינים) ובגיליון האמיתי נבדק שהסכומים ללא שינוי; **לא** נבדק עם דגם חדש אמיתי. המגבלות שנותרו: טבלת התגיות (`A35:A50`) רשימה קבועה, וטבלת החודשים בדשבורד (שורות 26-30) מכילה 5 חודשים בלבד לפני שורת הסיכום.
- **נתונים ישנים:** `A2` מציגה אזהרה כשהצילום האחרון ישן מיומיים.

## לא ידוע / לא נבדק
- ש-`fetch` מה-Worker עוקב נכון אחרי ההפניה (302) של Apps Script.
- איך Google Sheets מציג את עמודות הזמן.
- המבנה והנוסחאות של הלשוניות הקיימות בגיליון (`Dashboard`, `Models_Data`, `Raw_Backup`, `History_Log`). הסנכרון הזה לא כותב אליהן ולא מחליף אותן.
