# WU Attendance

Walailak University Attendance & Merit System.

This repository contains the Node.js web application, Supabase schema/migrations, and test suite.

## Requirements

- Node.js 24
- Supabase project for shared data (the configured project is documented in `SUPABASE-SETUP-th.md`)

## Run locally

1. Copy `.env.example` to `.env`.
2. Add the project's server-only `SUPABASE_SECRET_KEY` to `.env`.
3. Set `DATABASE_PROVIDER=supabase` and configure a private Admin password.
4. Run `npm start`.

For local offline development, `DATABASE_PROVIDER=sqlite` is also supported.

## Documentation

- [Thai project guide](README-th.md)
- [Supabase setup and database notes](SUPABASE-SETUP-th.md)
- [Test results and limitations](TEST-RESULTS-th.md)

## Security

Never commit `.env`, Supabase Secret API keys, database files, exported student data, or source spreadsheets. The full test-data reset is an Admin-only operation and should remain enabled only in a controlled testing environment.
