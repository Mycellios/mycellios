# Mycellios Engine API setup

Help the user connect their project to the hosted Mycellios Engine API.
This is a client integration. It does not install a compute node or enable contribution.

1. Identify the project's server-side language and existing OpenAI-compatible client. Explain the proposed changes before editing. Prefer the existing client.
2. Use the base URL `https://www.mycellios.com/v1`. Read `MYCELLIOS_API_KEY` from the server environment. If missing, direct the user to [API keys](https://www.mycellios.com/agent/app?settings=api-keys) and ask them to configure it privately. Never paste a key into chat, print it, commit it or ship it to the browser.
3. Ask which chat model the user wants from the models available to their account. Do not assume a free model or choose a paid fallback. Check pricing and availability before use.
4. Configure the client to send a POST to `/chat/completions` relative to that base URL, using bearer authentication and JSON. Replace MODEL_ID with the selected model.

```json
{"model":"MODEL_ID","messages":[{"role":"user","content":"Hello, Mycellios."}]}
```

5. Verify the request shape locally with a mock. Only send a live request after the user agrees to the model, data and possible Credit charges. Report whether the check was local or live and what remains to configure.

[Documentation](https://www.mycellios.com/docs) · [Pricing](https://www.mycellios.com/pricing)
