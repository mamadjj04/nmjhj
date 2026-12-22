# شروع سریع برمودا با ngrok

۱) محتویات این پوشه را در ریشه مخزن GitHub بارگذاری و Commit کن.
۲) در GitHub → Actions، workflow با نام `Bermooda Windows App - Mac AI Server` را اجرا کن؛ Artifact `Bermooda-Windows-Mac-Server` فایل نصب ویندوز را دارد.
۳) روی مک یک حساب ngrok رایگان بساز و از داشبورد توکن بگیر: https://dashboard.ngrok.com/get-started/your-authtoken
۴) یک‌بار اجرا کن: `ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN`
۵) چون کد قبلی در گزارش‌ها افشا شده، یک‌بار اجرا کن: `rm -f "$HOME/.bermooda/access-token"`
۶) در ریشه پروژه اجرا کن: `chmod +x scripts/start-mac-ai-server.sh && ./scripts/start-mac-ai-server.sh`
۷) URL از نوع `https://....ngrok-free.app` و کد دسترسی تازه را در تنظیمات برنامه ویندوز وارد کن.

مک و پنجره Terminal باید روشن بمانند. کاربران ویندوز به ngrok یا Ollama نیاز ندارند. پلن رایگان ngrok دارای سقف ۱GB خروجی و ۲۰٬۰۰۰ درخواست HTTP در ماه است. اگر DNS مک هنوز خراب باشد، ngrok هم وصل نخواهد شد.
