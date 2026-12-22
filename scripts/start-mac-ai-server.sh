#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATE="$HOME/.bermooda"
BIN="$HOME/.local/bin"
mkdir -p "$STATE" "$BIN"
chmod 700 "$STATE"
export PATH="$BIN:$PATH"

command -v node >/dev/null 2>&1 || { echo "Node.js نصب نیست؛ ابتدا Node.js را نصب کن."; exit 1; }
command -v ollama >/dev/null 2>&1 || { echo "Ollama نصب نیست."; exit 1; }

if ! curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  open -a Ollama >/dev/null 2>&1 || true
  echo "Ollama را باز کن و دوباره این اسکریپت را اجرا کن."
  exit 1
fi

MODELS="$(ollama list 2>/dev/null || true)"
for model in bermooda-hi bermooda-code bermooda-ask; do
  echo "$MODELS" | grep -q "$model" || { echo "مدل $model نصب نیست؛ ابتدا scripts/setup-macos.sh را اجرا کن."; exit 1; }
done

# Install official ngrok binary locally if it is not already available.
if ! command -v ngrok >/dev/null 2>&1; then
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64) ASSET="ngrok-v3-stable-darwin-amd64.zip" ;;
    arm64) ASSET="ngrok-v3-stable-darwin-arm64.zip" ;;
    *) echo "معماری مک پشتیبانی نمی‌شود: $ARCH"; exit 1 ;;
  esac
  echo "دریافت ngrok رسمی برای مک..."
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  curl -fL "https://bin.ngrok.com/c/bNyj1mQVY4c/$ASSET" -o "$TMP/ngrok.zip"
  /usr/bin/ditto -x -k "$TMP/ngrok.zip" "$TMP/unpacked"
  test -x "$TMP/unpacked/ngrok" || { echo "فایل اجرایی ngrok در بسته پیدا نشد."; exit 1; }
  install -m 755 "$TMP/unpacked/ngrok" "$BIN/ngrok"
  rm -rf "$TMP"
  trap - EXIT
fi

if ! ngrok config check >/dev/null 2>&1; then
  echo "ابتدا یک حساب رایگان ngrok بساز و Authtoken را از داشبورد بردار:"
  echo "https://dashboard.ngrok.com/get-started/your-authtoken"
  echo
  echo "سپس فقط یک‌بار این دستور را اجرا کن:"
  echo 'ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN'
  echo "به‌جای YOUR_NGROK_AUTHTOKEN توکن شخصی خودت را قرار بده؛ توکن را برای کسی نفرست."
  exit 1
fi

TOKEN_FILE="$STATE/access-token"
if [[ ! -s "$TOKEN_FILE" ]]; then
  (umask 077; openssl rand -hex 32 > "$TOKEN_FILE")
fi
chmod 600 "$TOKEN_FILE"

if [[ -f "$STATE/backend.pid" ]] && kill -0 "$(cat "$STATE/backend.pid")" 2>/dev/null; then
  echo "سرور برمودا از قبل در حال اجراست. ابتدا scripts/stop-mac-ai-server.sh را اجرا کن."
  exit 1
fi

cd "$ROOT"
node server/index.js > "$STATE/backend.log" 2>&1 &
SERVER_PID=$!
echo "$SERVER_PID" > "$STATE/backend.pid"
cleanup() {
  if [[ -n "${TUNNEL_PID:-}" ]]; then kill "$TUNNEL_PID" 2>/dev/null || true; fi
  kill "$SERVER_PID" 2>/dev/null || true
  rm -f "$STATE/backend.pid" "$STATE/tunnel.pid"
}
trap cleanup EXIT INT TERM

READY=0
for _ in {1..20}; do
  if curl -fsS http://127.0.0.1:8787/health >/dev/null 2>&1; then READY=1; break; fi
  sleep 1
done
if [[ "$READY" != 1 ]]; then
  echo "سرور برمودا بالا نیامد. گزارش: $STATE/backend.log"
  cat "$STATE/backend.log" || true
  exit 1
fi

echo
echo "============================================================"
echo "✅ سرور هوش مصنوعی برمودا روی مک آماده است."
echo "مدل‌ها فقط روی همین مک اجرا می‌شوند؛ Ollama خام در اینترنت باز نیست."
echo
echo "کد دسترسی را فقط به کاربران مورداعتماد بده:"
cat "$TOKEN_FILE"
echo
echo "اکنون ngrok یک آدرس HTTPS پایدارِ حساب تو را نمایش می‌دهد."
echo "آدرس HTTPS و کد دسترسی را در تنظیمات برنامه ویندوز وارد کن."
echo "پنجره ترمینال و مک را روشن نگه دار؛ با Ctrl+C سرور و تونل متوقف می‌شوند."
echo "============================================================"
echo

# Keep ngrok in foreground so its public HTTPS URL and connection state remain visible.
ngrok http 8787
