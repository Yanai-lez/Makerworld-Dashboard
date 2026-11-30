# חיבור MakerWorld Dashboard ל-Google Sheets

## מה צריך
- גיליון Google Sheets שאליו רוצים לשמור את הנתונים.
- גישה ל-Cloudflare Worker של הפרויקט.
- אין לשלוח לאף אחד את מפתח הסנכרון.

## 1. יצירת Apps Script
1. פותחים את קובץ Google Sheets הרצוי.
2. בתפריט: Extensions (תוספים) → Apps Script.
3. מוחקים את קוד הדוגמה ומדביקים את כל התוכן מהקובץ `Code.gs` שבתיקייה הזאת.
4. שומרים.

## 2. הגדרת מפתח סנכרון
1. יוצרים מחרוזת סודית אקראית באורך 24 תווים לפחות.
2. בעורך Apps Script מוסיפים זמנית בסוף הקובץ:
   `function initializeSyncToken() { setSyncToken('PASTE_YOUR_SECRET_HERE'); }`
3. מחליפים את הטקסט במפתח שיצרתם, שומרים ומריצים פעם אחת את `initializeSyncToken`.
4. מאשרים את הרשאות Google.
5. מוחקים את פונקציית העזר הזמנית ושומרים שוב. לא מוחקים את `setSyncToken`.

## 3. פריסת Web App
1. לוחצים Deploy → New deployment.
2. בוחרים Web app.
3. Execute as: Me.
4. Who has access: Anyone.
5. לוחצים Deploy ומאשרים.
6. מעתיקים את כתובת ה-Web app שמסתיימת ב-`/exec`.

## 4. הוספת שני Secrets ב-Cloudflare
ב-Cloudflare Dashboard פותחים את Worker בשם `makerworld-likes` → Settings → Variables and Secrets, ומוסיפים:

- `SHEETS_WEB_APP_URL` = כתובת ה-Web app שהעתקתם.
- `SHEETS_SYNC_TOKEN` = אותו מפתח סודי שהגדרתם בשלב 2.

שומרים ומבצעים Deploy ל-Worker.

## 5. פרסום האתר
יש למזג את Pull Request #1 לענף הראשי כדי לפרסם את שינויי האתר. לפני המיזוג יש לבדוק את השינויים; הם עדיין לא נבדקו מול גיליון אמיתי.

## איך יודעים שזה עובד
אחרי הפרסום והגדרת שני ה-Secrets, פותחים/מרעננים את האתר. אמורה להופיע הודעת סנכרון. בגיליון ייווצרו שלוש לשוניות חדשות:
- `API_Models` — רשימת המודלים העדכנית.
- `API_History` — שורת היסטוריה לכל צילום מצב חדש.
- `API_Raw` — גיבוי JSON מלא בחלקים.

הלשוניות הקיימות בגיליון לא אמורות להימחק או להשתנות.

## חשוב
- כרגע הקוד בענף נפרד ולא באתר הפעיל.
- הסנכרון לא נבדק בפועל מול חשבון Google או Worker מוגדר.
- אין להפעיל `?refresh=1` לצורך בדיקה בלי אישור, כי הוא עלול לצרוך קרדיטים מה-API.
