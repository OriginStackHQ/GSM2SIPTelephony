# Getting started

This walkthrough creates an account, registers a GSM gateway, creates an application, binds a number, and places a call or sends an SMS. Examples use `curl` and the local compose stack (`http://localhost:3080`).

## 1. Create an account

`POST /v1/accounts` is public (throttled per IP). The response contains `authId`, `authToken` and `callbackSecret` **once** — store them.

```bash
curl -X POST http://localhost:3080/v1/accounts \
  -H 'Content-Type: application/json' \
  -d '{"name":"Acme","email":"ops@acme.test"}'
```

```json
{
  "id": "0b8e…",
  "authId": "AC0Y2Q4M8N…",
  "name": "Acme",
  "email": "ops@acme.test",
  "status": "active",
  "authToken": "…43-char token…",
  "callbackSecret": "…"
}
```

Every `/v1/*` request now uses HTTP Basic auth with `authId` as the username and `authToken` as the password:

```bash
export AUTH_ID=AC0Y2Q4M8N…
export AUTH_TOKEN=…
curl -u "$AUTH_ID:$AUTH_TOKEN" http://localhost:3080/v1/gateways
```

See [conventions/authentication.md](conventions/authentication.md).

## 2. Register a gateway

A gateway is one GSM2SIP phone/device. Its SIP credentials are what you configure in the GSM2SIP app.

```bash
curl -u "$AUTH_ID:$AUTH_TOKEN" -X POST http://localhost:3080/v1/gateways \
  -H 'Content-Type: application/json' \
  -d '{"name":"gsm-1","sipUser":"1001","sipPassword":"a-strong-password"}'
```

After the device registers, it announces its SIM numbers and they are created automatically. You can also add them by hand (step 4).

## 3. Create an application

An application is your bot/webhook endpoint. `answerUrl` is required and must be reachable from the stack (inside Docker, use `host.docker.internal`).

```bash
curl -u "$AUTH_ID:$AUTH_TOKEN" -X POST http://localhost:3080/v1/applications \
  -H 'Content-Type: application/json' \
  -d '{"name":"bot","answerUrl":"http://host.docker.internal:7860/answer"}'
```

The Answer URL must return a `<Response>` with a `<Stream>` (see [xml/](xml/README.md)) and receives a signed `StartApp` request (see [webhooks/answer-url.md](webhooks/answer-url.md)).

## 4. Bind a number

```bash
curl -u "$AUTH_ID:$AUTH_TOKEN" -X POST http://localhost:3080/v1/numbers \
  -H 'Content-Type: application/json' \
  -d '{"msisdn":"+919876543210","gatewayId":"<gateway-id>","applicationId":"<application-id>"}'
```

Inbound calls to that number now go to the application. Rebinding applies to the next call, with no reload.

## 5. Place a call or send an SMS

**Outbound call** (the number must belong to you and be bound to an enabled gateway):

```bash
curl -u "$AUTH_ID:$AUTH_TOKEN" -X POST http://localhost:3080/v1/calls \
  -H 'Content-Type: application/json' \
  -d '{"fromNumber":"+919876543210","toNumber":"+14155550100","answerUrl":"https://bot.example.com/answer"}'
```

**SMS** (`applicationId` is required and must be authorised for the number):

```bash
curl -u "$AUTH_ID:$AUTH_TOKEN" -X POST http://localhost:3080/v1/messages \
  -H 'Content-Type: application/json' \
  -d '{"fromNumber":"+919876543210","toNumber":"+14155550100","text":"hi","applicationId":"<application-id>"}'
```

## Next

- [resources/calls.md](resources/calls.md) · [resources/messages.md](resources/messages.md)
- [webhooks/](webhooks/README.md) for the events your server receives
- [examples/simple-bot](../../examples/simple-bot/README.md) for a working Pipecat bot
