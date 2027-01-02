# Parent / Guardian Consent Form (Draft)
# अभिभावक सहमति पत्र (ड्राफ्ट)

> **Important Note:** Yeh ek draft template hai. Production/school/coaching mein use karne se pehle apni **legal team** se review aur final approval zaroor karwayein.

---

## Part A: English Version

**Institution Name:** `[School / Coaching Name]`
**Platform:** Online Proctoring System (`seven-code-arena-exam`)
**Contact / Grievance Email:** `[contact@example.com]`

### 1. Purpose of Data Collection
This form records the consent of the Parent / Legal Guardian for the student named below to take online exams using the Online Proctoring System.

### 2. What Information Is Collected (Current Version)
- **Account & Exam Data:** Student username/name, selected answers, score, exam start/end timestamps, and violation counts.
- **Activity Logs (IST Timestamp):** Events such as leaving the exam tab, exiting fullscreen, stopping screen share, camera errors, duplicate logins, face-count alerts (`no face` / `multiple faces`), and admin exemption notes.
- **Consent Record:** Parent/Guardian name, consent method, date, and withdrawal details (if withdrawn).

### 3. What Is NOT Collected (Current Version)
- Continuous webcam **video or audio is NOT recorded or uploaded** to the server.
- MediaPipe face detection runs **only inside the student's browser** to check whether a face is visible (0 / 1 / multiple faces).
- Screen share (`Entire Screen`) is checked in the browser to confirm sharing is active; screen video is **not recorded or stored** on the server.
- **Biometric Face Verification (if registered):** Only after active parent consent, an admin captures 3–5 numeric face embeddings (not raw registration photos) via `@vladmandic/human` to verify identity before and during the exam. Face mismatch does **NOT** auto-fail the exam; it creates a review log and (on pre-exam fail or 3 consecutive mid-exam mismatches) saves a single JPEG snapshot for **admin review only**. Admin can delete face data and snapshots at any time.
- *(Continuous webcam/screen video and audio are still **NOT** recorded or uploaded.)*

### 4. Who Can Access Data & How Long It Is Kept
- Only authorized **Admin(s)** can view exam scores, activity logs, and parent consent records.
- Data is stored on `[Hosting Provider / Server Location]` for `[Retention Period, e.g., 1 academic year / X months]`, after which it will be deleted or archived per institution policy.

### 5. Right to Withdraw Consent
- I understand that I can **withdraw this consent at any time** by contacting `[contact@example.com]` or the Admin.
- Once consent is withdrawn, the student will **not be able to open or start** online exams until fresh consent is provided. Alternative offline/in-person exam arrangements (if any) will follow institution policy: `[Alternative Option]`.

### 6. Declaration
- [ ] I am the Parent / Legal Guardian of the student named below.
- [ ] I have read and understood this notice, and I voluntarily give consent for online proctored exams as described above.

| Field | Details |
|---|---|
| Student Name / Username | `___________________________` |
| Parent / Guardian Name | `___________________________` |
| Relationship to Student | `___________________________` |
| Phone / Email | `___________________________` |
| Consent Method | `[ ] Signed Paper  [ ] Email  [ ] Verified Call  [ ] Digital Form  [ ] In Person` |
| Parent / Guardian Signature | `___________________________` |
| Student Signature *(if applicable)* | `___________________________` |
| Date (`YYYY-MM-DD`) | `___________________________` |
| Verified / Recorded By (Admin) | `___________________________` |

---

## भाग B: हिंदी संस्करण (Hindi Version)

**संस्था का नाम:** `[स्कूल / कोचिंग का नाम]`
**प्लेटफ़ॉर्म:** Online Proctoring System (`seven-code-arena-exam`)
**संपर्क / शिकायत ईमेल:** `[contact@example.com]`

### 1. सहमति का उद्देश्य
यह फ़ॉर्म नीचे दिए गए छात्र/छात्रा को Online Proctoring System के माध्यम से ऑनलाइन परीक्षा देने की अनुमति देने हेतु माता-पिता / कानूनी अभिभावक की सहमति दर्ज करने के लिए है।

### 2. कौन-सा डेटा लिया जाता है (वर्तमान संस्करण)
- **खाता और परीक्षा डेटा:** छात्र का यूज़रनेम/नाम, चुने गए उत्तर, स्कोर, परीक्षा शुरू/समाप्त होने का समय, और उल्लंघन (violation) की गिनती।
- **गतिविधि लॉग (IST समय के साथ):** टैब बदलना, फ़ुलस्क्रीन बंद होना, स्क्रीन शेयर बंद होना, कैमरा त्रुटि, दूसरी जगह से लॉगिन, चेहरे की गिनती से जुड़े अलर्ट (`चेहरा नहीं दिखा` / `एक से ज़्यादा चेहरे`), और एडमिन द्वारा दी गई छूट की टिप्पणी।
- **सहमति रिकॉर्ड:** अभिभावक का नाम, सहमति का तरीका, तारीख़, और सहमति वापस लेने का विवरण (यदि लागू हो)।

### 3. कौन-सा डेटा **नहीं** लिया जाता (वर्तमान संस्करण)
- वेबकैम का लगातार **वीडियो या ऑडियो रिकॉर्ड या सर्वर पर अपलोड नहीं** होता है।
- MediaPipe फ़ेस डिटेक्शन केवल **छात्र के ब्राउज़र के अंदर** चलता है (केवल यह देखने के लिए कि 0, 1, या 1 से ज़्यादा चेहरे हैं)।
- स्क्रीन शेयर (`Entire Screen`) की जाँच ब्राउज़र में होती है; स्क्रीन का वीडियो सर्वर पर **रिकॉर्ड या सेव नहीं** होता।
- **बायोमेट्रिक फ़ेस वेरिफ़िकेशन (यदि पंजीकृत हो):** सक्रिय अभिभावक सहमति के बाद ही एडमिन `@vladmandic/human` से 3–5 न्यूमेरिक फ़ेस एम्बेडिंग्स (बिना रजिस्ट्रेशन फ़ोटो सेव किए) दर्ज करता है। चेहरा मैच न होने पर परीक्षा **ऑटो-फ़ेल नहीं** होती — केवल एडमिन समीक्षा के लिए लॉग और (शुरुआत में फेल या बीच में लगातार 3 बार मिसमैच होने पर) एक स्नैपशॉट सेव होता है। एडमिन फ़ेस डेटा और स्नैपशॉट कभी भी डिलीट कर सकता है।
- *(लगातार वेबकैम/स्क्रीन वीडियो और ऑडियो अब भी **रिकॉर्ड या अपलोड नहीं** होते।)*

### 4. डेटा कौन देख सकता है और कितने समय तक रहेगा
- केवल अधिकृत **एडमिन** स्कोर, गतिविधि लॉग, और अभिभावक सहमति रिकॉर्ड देख सकते हैं।
- डेटा `[Hosting Provider / Server Location]` पर `[अवधि, जैसे 1 शैक्षणिक सत्र / X माह]` तक सुरक्षित रखा जाएगा, जिसके बाद संस्था की नीति अनुसार हटा/आर्काइव किया जाएगा।

### 5. सहमति वापस लेने का अधिकार
- मैं समझता/समझती हूँ कि मैं **`[contact@example.com]` या एडमिन से संपर्क करके कभी भी यह सहमति वापस ले सकता/सकती हूँ**।
- सहमति वापस लेने पर, नई सहमति मिलने तक छात्र **ऑनलाइन परीक्षा शुरू या खोल नहीं सकेगा**। वैकल्पिक ऑफ़लाइन परीक्षा की व्यवस्था संस्था की नीति के अनुसार होगी: `[वैकल्पिक व्यवस्था]`।

### 6. घोषणा
- [ ] मैं नीचे दिए गए छात्र/छात्रा का माता/पिता या कानूनी अभिभावक हूँ।
- [ ] मैंने यह जानकारी पढ़ और समझ ली है, और अपनी स्वेच्छा से उपरोक्त शर्तों के तहत ऑनलाइन परीक्षा की सहमति देता/देती हूँ।

| विवरण | जानकारी |
|---|---|
| छात्र का नाम / यूज़रनेम | `___________________________` |
| माता-पिता / अभिभावक का नाम | `___________________________` |
| छात्र से संबंध | `___________________________` |
| फ़ोन / ईमेल | `___________________________` |
| सहमति का तरीका | `[ ] हस्ताक्षरित कागज़  [ ] ईमेल  [ ] फ़ोन सत्यापन  [ ] डिजिटल फ़ॉर्म  [ ] प्रत्यक्ष` |
| अभिभावक के हस्ताक्षर | `___________________________` |
| छात्र के हस्ताक्षर *(यदि लागू हो)* | `___________________________` |
| तारीख़ (`YYYY-MM-DD`) | `___________________________` |
| सत्यापित / दर्ज करने वाले (एडमिन) | `___________________________` |

---

## Legal Team Se Kya Confirm Karna Hai (Checklist)

1. **Age threshold & Verifiable Parental Consent (India — DPDP Act 2023):**
   - Agar student 18 saal se kam hai, to kaun-se **verification methods** (Signed Paper / Email OTP / DigiLocker / Verified Call / In-Person ID check) legally acceptable "verifiable parental consent" maane jaenge?
   - Kya **18+ students** ke liye bhi parent consent chahiye ya sirf student self-consent?
2. **Privacy Notice Language & Content:**
   - Kya Hindi + English (ya kisi regional language — DPDP Act ke Eighth Schedule ke mutaabik) mein notice dena zaroori hai?
   - Notice mein **Data Fiduciary** ka exact legal naam, registered address, aur **Grievance Officer / Contact** details sahi honi chahiye.
3. **Retention & Deletion Policy:**
   - Exam data, logs, aur parent consent records **kitne time** tak rakhna mandatory hai, aur kab delete karna hai?
   - Consent withdraw hone par sirf exam access band karna kaafi hai ya purane logs/data bhi delete karna padega?
4. **Third-Party / Cross-Border Processing Notice:**
   - MediaPipe WASM/model files abhi `cdn.jsdelivr.net` aur `storage.googleapis.com` se load hote hain (aur hosting cloud server location India ya bahar ho sakta hai). Kya iske liye alag disclosure chahiye?
5. **Proof & Audit Storage:**
   - Signed paper forms, emails, ya call verification notes kahan aur kitne saal tak safely archive karne hain (app mein abhi sirf metadata — naam, tareeka, tareekh — store hota hai)?
6. **Alternative Exam Option:**
   - Agar koi parent consent dene se mana kare ya wapas le le, to student ke liye **non-proctored / offline exam alternative** kya hoga?
7. **Future Biometric / Snapshot Update:**
   - Agar aage `@vladmandic/human` face embeddings ya mismatch snapshots add honge, to kya fresh consent aur alag biometric notice mandatory hoga?
