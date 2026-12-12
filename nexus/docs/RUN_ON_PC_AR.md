# تشغيل NEXUS+ على جهازك (ويندوز أو ماك)

مناسب للتجربة أو لشخص واحد. المنصة تعمل فقط وجهازك شغّال، ولا يفتحها غيرك من الإنترنت.

## مرة واحدة
1. ثبّت **Docker Desktop** من https://www.docker.com/products/docker-desktop/ وافتحه (انتظر حتى يصبح أخضر "Engine running").
2. نزّل المشروع ZIP: https://github.com/Hadiive/HadiTv/archive/refs/heads/claude/relaxed-heisenberg-wu7y0d.zip ثم فك الضغط.
3. افتح المجلد `nexus` داخله.

## التشغيل
- **ويندوز:** دبل كلك على `start-windows.bat`.
- **ماك:** افتح Terminal في مجلد `nexus` واكتب `./start-local.sh`.

أول مرة يسأل أسئلة الإعداد: اضغط **Enter** على كل سؤال (أو أدخل مفاتيح Discord إن وجدت). البناء الأول يأخذ 5–15 دقيقة، ثم يفتح http://localhost:8080 تلقائيًا.

- **بدون مفاتيح Discord:** يظهر زر دخول بحسابات تجريبية، وكل الميزات تعمل بمحتوى تجريبي معلَّم.
- **مع مفاتيح Discord:** أضف في بوابة Discord رابط Redirect: `http://localhost:8080/api/auth/discord/callback`.

## إيقاف / تشغيل لاحقًا
- إيقاف: من Docker Desktop ← Containers ← `nexus` ← Stop.
- تشغيل مرة ثانية: نفس الملف `start-windows.bat`.
