---
title: Databases & APIs
parent: Features
nav_order: 4
---

# Databases & APIs

## Database client (right side → DB)

Connect to **PostgreSQL, MySQL/MariaDB, Oracle** (no Oracle client software needed) and **SQL Server**.

- Settings found in `.env` (`DATABASE_URL`, `DB_HOST` …) or Spring `application.properties/yml` are offered as
  **Found a database — Connect**. You can also paste a connection URL.
- Browse tables and columns; double-click a table for its first 100 rows.
- SQL console: autocomplete for tables and columns, `Ctrl+Enter` runs the statement under the cursor, **Run all** runs each
  statement in turn. Results: sort, copy, CSV / JSON export, **Ask AI about this**.
- **✨ Describe the data you want** — the AI writes the SQL from your real schema.
- Safety: mark production connections **read-only**; DROP/TRUNCATE and UPDATE/DELETE without WHERE ask first; passwords are
  encrypted with your system keychain. The AI can only run read queries (`run_sql`).

## API tester

Three ways in: click **▶ Test API** above any route in the code, right-click inside a route handler → **Test this API**,
or open **API** in the right sidebar for the list of all endpoints. Requests open in the bottom work area.

- Endpoints are found in your code: **Spring, Ktor, FastAPI, Flask, Express, NestJS** — with path and query parameters and a
  **JSON body built from the request model** (DTO, Pydantic model, data class, record — nested types too). You only fill in values.
- The server address comes from the app you started in the Run panel.
- Params, headers, body (JSON / text / form), Bearer or Basic auth, pretty responses, history, saved requests, copy as cURL.
- **✨ Fill example values** reads the handler and fills realistic data; errors get **Fix with AI**; jump to the handler code.

The AI has the same powers: `list_api_endpoints`, `send_http_request`.
