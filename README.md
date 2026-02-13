# ERPNext WhatsApp Integration

Two-way WhatsApp communication system for ERPNext. Sends automated notifications to business owners and customers when website orders are created, and handles incoming customer commands (TRACK, CANCEL, HELP).

**100% Open Source | Dual Number Architecture | Full ERPNext UI | Zero API Costs**

---

## ⚠️ Legal Disclaimer

This integration uses **whatsapp-web.js**, an unofficial WhatsApp Web API client. Using it **violates WhatsApp's Terms of Service**. Use at your own risk.

**Risks:** Account suspension/ban, delivery failures, no official support.

**Recommendations:** Use dedicated phone numbers (not personal), start with low volumes, ramp up gradually, maintain email fallback.

---

## Features

- **Full ERPNext UI Dashboard** — QR code scanning, health monitoring, message logs — all inside ERPNext, no terminal needed
- **Dual Number Architecture** — Separate outbound (sends) and inbound (receives) WhatsApp numbers for risk isolation
- **Business Owner Notifications** — Instant WhatsApp alert on new website orders
- **Customer Order Confirmations** — Automated confirmation with order summary
- **Two-Way Communication** — Customer commands (TRACK, HELP, CANCEL) + message forwarding to owner
- **Rate Limiting** — 120 msgs/hour, 500 msgs/day with human-like delays
- **Message Deduplication** — Prevents duplicate sends within 5-minute window
- **Retry with Exponential Backoff** — 3 attempts at 5s, 15s, 45s
- **Message Queue** — Queues messages when rate limited or disconnected
- **Fallback Email** — Email notification if WhatsApp fails
- **Audit Trail** — Full message logging with WhatsApp Message Log DocType
- **Auto-Start on Boot** — systemd service, no manual intervention
- **Session Persistence** — WhatsApp session survives restarts, no re-scan needed
- **Auto-Reconnection** — Up to 10 reconnection attempts with backoff

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                    ERPNext (sa7ba.com)                               │
│                                                                     │
│  ┌─────────────────┐    ┌──────────────────────────────────────┐   │
│  │ WhatsApp         │    │ WhatsApp Dashboard (Frappe Page)     │   │
│  │ Settings         │    │  • QR code scanning (in-browser)     │   │
│  │ (DocType)        │    │  • Connection status (live)          │   │
│  └────────┬────────┘    │  • Rate limit gauges                 │   │
│           │              │  • Message queue status              │   │
│  ┌────────▼────────┐    │  • Recent message logs               │   │
│  │ Sales Order Hook │    └──────────────┬───────────────────────┘   │
│  │ (after_insert)   │                   │ Proxied API calls         │
│  └────────┬────────┘                   │ (get_qr_code,             │
│           │                             │  get_gateway_health)      │
│  ┌────────▼────────────────────────────▼───────────────────────┐   │
│  │              Python API Layer (whatsapp_api.py)              │   │
│  │  • send notifications to gateway                            │   │
│  │  • receive webhooks from gateway                            │   │
│  │  • proxy QR/health requests for dashboard                   │   │
│  │  • command parser (TRACK, CANCEL, HELP)                     │   │
│  │  • message logging                                          │   │
│  └────────────────────────┬────────────────────────────────────┘   │
└───────────────────────────┼─────────────────────────────────────────┘
                            │ HTTP (localhost:3000)
┌───────────────────────────▼─────────────────────────────────────────┐
│              WhatsApp Gateway (Node.js + systemd)                    │
│                                                                     │
│  ┌─────────────────────┐    ┌─────────────────────┐                │
│  │  Outbound Instance  │    │  Inbound Instance   │                │
│  │  (sends messages)   │    │  (receives replies)  │                │
│  │  Own QR + session   │    │  Own QR + session    │                │
│  └─────────┬───────────┘    └──────────┬──────────┘                │
│            │                            │                           │
│  ┌─────────▼────────────────────────────▼──────────┐               │
│  │  Rate Limiter · Deduplication · Message Queue   │               │
│  └─────────────────────┬───────────────────────────┘               │
└────────────────────────┼────────────────────────────────────────────┘
                         │ WhatsApp Web Protocol
                         ▼
                  WhatsApp Servers → 📱 Phones
```

**Key design decisions:**
- Gateway runs on **localhost:3000** — never exposed publicly
- All browser requests go through **ERPNext API proxy** — no CORS issues, no exposed ports
- **systemd** auto-starts gateway on boot — no Docker, no manual `pm2 start`
- **Dual numbers** isolate risk — if outbound gets banned, inbound still works

---

## Project Structure

```
erpnext-whatsapp/
├── gateway/                              # WhatsApp Gateway (Node.js)
│   ├── src/
│   │   ├── server.js                     # Express server + CORS
│   │   ├── services/
│   │   │   ├── whatsapp.js               # Dual instance manager
│   │   │   ├── deduplication.js           # Message dedup
│   │   │   └── messageQueue.js            # In-memory queue + retry
│   │   ├── middleware/
│   │   │   ├── auth.js                    # API key auth
│   │   │   └── rateLimit.js               # Token bucket rate limiter
│   │   ├── routes/
│   │   │   └── messages.js                # /send-message, /health, /qr/:instance
│   │   └── utils/
│   │       └── logger.js                  # Winston + phone hashing
│   ├── tests/                             # Jest unit tests
│   ├── whatsapp-gateway.service           # systemd service file
│   ├── nginx-whatsapp-gateway.conf        # nginx reference config
│   ├── ecosystem.config.js                # PM2 config (alternative)
│   ├── package.json
│   └── .env.example
│
├── erpnext-app/                           # ERPNext Custom Frappe App
│   ├── whatsapp_integration/
│   │   ├── hooks.py                       # Sales Order after_insert hook
│   │   ├── api/
│   │   │   └── whatsapp_api.py            # All API endpoints + webhook + command parser
│   │   ├── notifications/
│   │   │   ├── message_formatter.py       # Message templates
│   │   │   └── sales_order_notification.py
│   │   ├── page/
│   │   │   └── whatsapp_dashboard/        # Full UI dashboard (Frappe Page)
│   │   │       ├── whatsapp_dashboard.js
│   │   │       ├── whatsapp_dashboard.html
│   │   │       └── whatsapp_dashboard.json
│   │   └── doctype/
│   │       ├── whatsapp_settings/         # Settings (Single DocType)
│   │       └── whatsapp_message_log/      # Audit log DocType
│   ├── setup.py
│   └── requirements.txt
│
├── docker-compose.yml                     # Optional Docker setup
├── README.md
└── .gitignore
```

---

## Installation

### Step 1: Copy project to server

```bash
scp -r /home/shakeel/erpnext-whatsapp shakeel@157.173.101.39:/opt/erpnext-whatsapp
```

### Step 2: Install gateway dependencies

```bash
cd /opt/erpnext-whatsapp/gateway
npm install
```

### Step 3: Configure gateway

```bash
cp .env.example .env
nano .env
```

Set these values:
- `GATEWAY_API_KEY` — a strong random string
- `ERPNEXT_API_KEY` / `ERPNEXT_API_SECRET` — generate from ERPNext User settings
- `DUAL_NUMBER_MODE=true` — for 2 separate numbers

### Step 4: Install systemd service (auto-start on boot)

```bash
# Create logs directory
mkdir -p /opt/erpnext-whatsapp/gateway/logs

# Install the service
sudo cp /opt/erpnext-whatsapp/gateway/whatsapp-gateway.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable whatsapp-gateway
sudo systemctl start whatsapp-gateway

# Check status
sudo systemctl status whatsapp-gateway
```

The gateway now **auto-starts on every server reboot**. No manual intervention needed.

### Step 5: Install ERPNext app

```bash
cd ~/frappe-bench
bench get-app /opt/erpnext-whatsapp/erpnext-app
bench --site sa7ba.com install-app whatsapp_integration
bench --site sa7ba.com migrate
bench restart
```

### Step 6: Configure in ERPNext UI

1. Go to **WhatsApp Settings** (search bar)
2. Set **Gateway URL** = `http://localhost:3000`
3. Set **Gateway API Key** = same key from `.env`
4. Set **Business Owner Number** = your WhatsApp number
5. Enable **Dual Number Mode** ✓
6. Save

### Step 7: Scan QR codes in ERPNext UI

1. Go to **WhatsApp Dashboard** (search bar or link in Settings)
2. Scan the **Outbound** QR code with your first phone (sending number)
3. Scan the **Inbound** QR code with your second phone (receiving number)
4. Both should show green "Connected" status

### Step 8: Test

Create a Sales Order with **Source = "Website"** → check your WhatsApp for the notification.

---

## Daily Usage

**Your client never needs to touch the terminal.** Everything is in the ERPNext UI:

- **WhatsApp Settings** → Configure numbers, notifications, business info
- **WhatsApp Dashboard** → Monitor connection, scan QR if needed, view rate limits
- **WhatsApp Message Log** → View all sent/received messages, filter by status/order

The gateway auto-starts on boot and auto-reconnects on disconnection.

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| QR code not showing in dashboard | Check gateway: `sudo systemctl status whatsapp-gateway` |
| Messages not sending | Open WhatsApp Dashboard, check outbound status |
| Hook not triggering | Check Error Log in ERPNext; verify app installed |
| Session expired | QR will appear automatically in dashboard — just scan again |
| Gateway won't start | Check logs: `sudo journalctl -u whatsapp-gateway -f` |

### Restart gateway

```bash
sudo systemctl restart whatsapp-gateway
```

### View gateway logs

```bash
sudo journalctl -u whatsapp-gateway -f
```

---

## Running Tests

```bash
cd /opt/erpnext-whatsapp/gateway
npm test
```

---

## Uninstall

```bash
# Stop and disable gateway
sudo systemctl stop whatsapp-gateway
sudo systemctl disable whatsapp-gateway
sudo rm /etc/systemd/system/whatsapp-gateway.service
sudo systemctl daemon-reload

# Remove ERPNext app
cd ~/frappe-bench
bench --site sa7ba.com uninstall-app whatsapp_integration
bench remove-app whatsapp_integration
bench restart
```

---

## License

MIT
