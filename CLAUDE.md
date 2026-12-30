# CLAUDE.md – פנקס (פנקס חובות דיגיטלי למכולות)

אב-טיפוס PWA למוכר בלבד, לפי מסמך PRD 2.0. ממשק בעברית (RTL). Vanilla JS, ללא תלויות וללא build.

## הרצה ובדיקה
- שרת: `powershell -ExecutionPolicy Bypass -File serve.ps1` (פורט מ-`$env:PORT`, ברירת מחדל 8080). ב-Claude Desktop: `preview_start` עם `pinkas` מ-`.claude/launch.json`.
- `python` במחשב הזה הוא רק ה-stub של Microsoft Store – לא להשתמש בו.
- חובה localhost/https: `crypto.subtle` (hash ל-PIN) ו-Service Worker לא עובדים בלי secure context.
- אין טסטים אוטומטיים. בודקים בדפדפן; נוח להריץ JS שמפעיל `KeyboardEvent('keydown')` על `document` (הקלדת `type` של כלי הדפדפן לא מפעילה את מקלדת ה-PIN).
- איפוס נתונים: `localStorage.removeItem('pinkas.v1')` ורענון – ה-seed נטען מחדש.
- קודי הדגמה (ערכי בדיקה בלבד) מופיעים ב-`README.md` ובראש `app.js`.

## מבנה
- `index.html` – מעטפת בלבד; כל ה-UI מרונדר מ-`app.js` לתוך `#app`.
- `app.js` – כל הלוגיקה, בסדר הזה: utils → PIN hashing → data/seed → ניווט → `mountPinPad` → `VIEWS.*` → `boot()`.
- `styles.css` – design tokens ב-`:root` עם dark mode; כל צבע חדש מוגדר כ-token בשלושת הבלוקים (light, `prefers-color-scheme`, `[data-theme="dark"]`).
- `sw.js` – network-first ל-app shell. קובץ חדש ב-shell → להוסיף ל-`SHELL` ולהעלות את `CACHE`.
- `serve.ps1` – שרת סטטי מינימלי.

## ארכיטקטורה ומוסכמות
- **ניווט**: `go(name, params)` מציב את `view` וקורא ל-`render()`, שמריץ את `VIEWS[view.name]`. מסך חדש = פונקציה חדשה ב-`VIEWS`. מסכי צוות עוטפים את התוכן ב-`shell(activeTab, html)`; מסכים שפונים ללקוח (`confirm`, `cancelPin`, `setPin`) משתמשים ב-`.facing` בלי ניווט.
- **מקלדת פיזית**: משתנה אחד `keyHandler` שמתאפס בכל `render()`. מסך שרוצה מקשים מציב אותו מחדש.
- **PIN pad**: `mountPinPad(host, onComplete)` – הספרה הרביעית מפעילה את `onComplete` אוטומטית (בלי כפתור אישור, PRD 5.2.5). ערך החזרה: `true` = הצלחה, string = שגיאה (רעידה + הודעה), `null` = ניקוי שקט.
- **אימות PIN לקוח** תמיד דרך `verifyCustomerPin` – היא סופרת ניסיונות שגויים, נועלת אחרי `MAX_PIN_FAILS` וכותבת ליומן.
- **כסף**: מספרים שלמים באגורות בכל מקום. תצוגה רק דרך `fmt()`.
- **יתרה** לא נשמרת – מחושבת ב-`balance(cid)` מעסקאות `status: 'active'`.
- **שמירה**: כל שינוי ב-`db` → `audit(...)` ואז `save()`. `ACTION_LABEL` חייב לכלול כל `action` חדש.
- **HTML**: כל טקסט ממשתמש עובר דרך `esc()` לפני הכנסה ל-innerHTML.
- מספרים/סכומים בתוך טקסט עברי – לעטוף ב-`class="num"` (LTR מבודד). מקלדות מספרים הן `direction: ltr`.

## כללים עסקיים שאסור לשבור (PRD)
- BR-01/04: אין עסקה (חוב או תשלום) בלי PIN לקוח, או Override של Owner שנרשם ביומן.
- עזרה בסתר: תרומות ב-`db.donations` (באישור PIN התורם דרך `verifyCustomerPin`), חלוקה = `payment` עם `gift`+`fromFund` ו-`approval: 'override'` באישור קוד מנהל. יתרת הקופה מחושבת ב-`fundBalance()`. `donorId` נשמר אבל לא מוצג באף מסך ולא נכתב ביומן; אין קישור בין תרומה לחלוקה; במסכי `fund`/`give*` אין שמות לקוחות (חוץ מתודה לתורם עצמו). רק Owner רואה שתשלום הוא עזרה.
- BR-02: רק סכום ותאריך – בלי פירוט מוצרים.
- BR-03: PIN נשמר רק כ-`salt` + `pinHash` (PBKDF2-SHA256, 100k). לעולם לא לשמור, להציג או לרשום ביומן PIN גלוי.
- BR-05: טלפון ייחודי לכל לקוח (`normPhone` להשוואה).
- 5.3: ביטול לא מוחק – רק `status: 'cancelled'`. Employee תוך 15 דק׳ עם PIN לקוח; אחרת Owner בלבד. יומן הפעולות הוא append-only.
- הרשאות: פתיחת לקוח, איפוס PIN, שינוי תקרה, Override, דוח ויומן – Owner בלבד (`isOwner()`).
- יעד KPI: עסקה מלאה מתחת ל-7 שניות – לא להוסיף שלבים/כפתורים לזרימת הקופה בלי סיבה טובה.

## מגבלות ידועות (מכוונות לאב-טיפוס)
- localStorage במקום ענן (BR-06); Multi-Device מודגם בין לשוניות דרך אירוע `storage`.
- הרשאות נאכפות בצד לקוח בלבד. בגרסת production: אכיפה, hashing ויומן בשרת, pepper ו-rate limiting ל-PIN.
- SMS/סליקה (Premium) – כרטיס teaser בלבד. Offline queue – Post-MVP.
