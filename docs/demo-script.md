# Demonstration script

Record the running application, not slides. Target length: 6 minutes. Use only the synthetic demo data, and keep `.env` files, keys and other browser tabs off screen.

## Set up

```bash
docker compose up --build
cd backend && npm run eval
```

## Scenes

| # | Show | Say |
|---:|---|---|
| 1 | Log in as receptionist, doctor and billing officer in turn | The same patient, three different views. |
| 2 | Try to book an overlapping appointment | The database blocks the double booking. |
| 3 | Ask: “What is the policy on how long record requests take?” | The answer is 15 business days, with its source. |
| 4 | Ask for a diagnosis | The assistant declines clinical questions. |
| 5 | Set a data-sharing consent to expire, then search patients through FHIR | The patient disappears from the results once consent ends. |
| 6 | Settings → live LLM check, then the live evaluation report | Say clearly which results are mock and which are live. |

## Before you publish

- Every number you say must be on screen or in a committed report.
- Say which parts are simulated; the list is in the README.
- Upload to YouTube, then put the link in the README next to "Demonstration video".
