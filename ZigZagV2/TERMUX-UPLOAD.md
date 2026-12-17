# رفع دمج ZigZag إلى GitHub عبر Termux

حزمة ZIP الجديدة تحتوي **مصدر المستودع الكامل** مع دمج ZigZag: فيها مجلدات المحركات الموجودة، وDockerfile الجذري، والمشغّل، ومصدر ZigZag. لا تحتوي `.git` أو `node_modules` أو أي Discord tokens. طبّقها على نسخة Git نظيفة من المستودع نفسه، من جذر `Deobfuscations`؛ لا ترفع مجلد `ZigZagV2/` منفردًا.

## 1) جهّز Termux والمستودع

```sh
pkg update -y
pkg install -y git unzip openssh
termux-setup-storage
```

استنسخ **مستودعك الكامل** إن لم يكن موجودًا بالفعل، أو انتقل إلى مجلد النسخة الموجودة. استخدم نسخة نظيفة على أساس إصدار المستودع نفسه؛ احفظ/انقل أي تعديلات محلية قبل فك الحزمة لأنها تحتوي جميع ملفات المصدر المتتبعة:

```sh
cd ~
git clone "https://github.com/OWNER/REPOSITORY.git" Deobfuscations
cd ~/Deobfuscations
git branch --show-current
git status --short
```

استبدل `OWNER/REPOSITORY` بعنوان مستودعك قبل تنفيذ أمر `git clone`. إذا كان المستودع موجودًا في مسار آخر، استخدم مساره بدل `~/Deobfuscations`. لا تنشئ مستودعًا جديدًا من ملفات ZIP وحدها.

## 2) طبّق ZIP فوق جذر المستودع

نزّل `Deobfuscations-Railway-Bot-Selector-Termux.zip` إلى مجلد Downloads، ثم نفّذ:

```sh
REPO="$HOME/Deobfuscations"
ZIP="$HOME/storage/downloads/Deobfuscations-Railway-Bot-Selector-Termux.zip"
unzip -o "$ZIP" -d "$REPO"
cd "$REPO"
git status --short
git diff --check
```

إذا كان المسار مختلفًا، عدّل `REPO` فقط. الحزمة الكاملة تحتوي المحركات بجانب `DiscordBot/` و`ZigZagV2/` في الجذر. تأكد أن الاستخراج لم ينشئ مجلدًا فرعيًا إضافيًا، وأن `git status` يعرض فقط تغييرات الدمج؛ إذا ظهرت تعديلات كثيرة غير متوقعة، أوقف العملية وتحقق من الفرع/النسخة قبل المتابعة.

## 3) أضف تغييرات الدمج المقصودة فقط

لا تستخدم `git add .`؛ قد يحتوي مجلدك على ملفات محلية أخرى. أضف ملفات هذا التغيير المحددة:

```sh
git add DiscordBot/Dockerfile DiscordBot/src/process-runner.js \
  DiscordBot/test/process-runner.test.js start-bot.js \
  ZigZagV2/.gitignore ZigZagV2/.env.example \
  ZigZagV2/README.md ZigZagV2/TERMUX-UPLOAD.md \
  ZigZagV2/package.json ZigZagV2/package-lock.json \
  ZigZagV2/src ZigZagV2/test ZigZagV2/vendor
git diff --cached --check
git diff --cached --stat
git status --short
```

تأكد أن القائمة لا تتضمن بيانات أو ملفات شخصية غير مقصودة، ثم احفظ وادفع الفرع الحالي:

```sh
git commit -m "Integrate ZigZag bot selector for Railway"
git push -u origin "$(git branch --show-current)"
```

بعدها افتح GitHub وتحقق من الفرع أو أنشئ Pull Request بالطريقة المعتادة. لا ترفع أي Discord token إلى GitHub.

## مصادقة GitHub باستخدام SSH (إن لم يكن `git push` مهيأً)

لا تضع كلمة مرور أو token في ملف أو أمر محفوظ. أنشئ مفتاح SSH في Termux:

```sh
ssh-keygen -t ed25519 -C "termux-github"
eval "$(ssh-agent -s)"
ssh-add ~/.ssh/id_ed25519
cat ~/.ssh/id_ed25519.pub
```

أضف **المفتاح العام فقط** (`.pub`) إلى GitHub من Settings → SSH and GPG keys، ثم استبدل `OWNER/REPOSITORY` بعنوان مستودعك واضبط origin على رابط SSH:

```sh
git remote set-url origin "git@github.com:OWNER/REPOSITORY.git"
ssh -T git@github.com
git push -u origin "$(git branch --show-current)"
```

لا تشارك ملف المفتاح الخاص `~/.ssh/id_ed25519`.

## 4) اختر البوت في Railway

اترك **Root Directory** عند جذر المستودع واستخدم `railway.json` الجذري. لا تختَر `ZigZagV2/` كجذر خدمة Railway.

لتشغيل ZigZag فقط، أضف في Railway Variables:

```text
BOT-TYPE=zigzag
ZIGZAG_DISCORD_TOKEN=<توكن تطبيق ZigZag>
ZIGZAG_SAFE_MODE=1
ZIGZAG_MOONVEIL_CS_ENABLED=0
```

ولتشغيل Arena فقط:

```text
BOT-TYPE=arena
ARENA_DISCORD_TOKEN=<توكن تطبيق Arena>
```

يعمل `start-bot.js` على تشغيل عملية واحدة فقط. إذا كانت لديك خدمة Arena موجودة، فإن تغيير `BOT-TYPE` يبدّل البرنامج الذي تبدأه تلك الخدمة؛ لا تترك متغير التوكن يشير إلى تطبيق البوت الآخر. احتفظ بفحص Railway الحالي `/healthz`؛ ZigZag يستخدم endpoint الصحة نفسه، وRailway يوفّر `PORT` تلقائيًا. فعّل **Message Content Intent** لتطبيق Discord المختار.
