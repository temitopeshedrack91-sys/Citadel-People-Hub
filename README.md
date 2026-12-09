# Citadel People Hub

[![Laravel](https://img.shields.io/badge/Laravel-13-FF2D20?style=flat&logo=laravel&logoColor=white)](https://laravel.com)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat&logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Vite](https://img.shields.io/badge/Vite-latest-646CFF?style=flat&logo=vite&logoColor=white)](https://vitejs.dev)
[![PHP](https://img.shields.io/badge/PHP-8.2%2B-777BB4?style=flat&logo=php&logoColor=white)](https://php.net)
[![MySQL](https://img.shields.io/badge/MySQL-8%2F9-00758F?style=flat&logo=mysql&logoColor=white)](https://www.mysql.com)

> End-to-end HR, organizational hierarchy, and two-stage leave management platform supporting multiple corporate entities, real-time server-sent event updates, attendance, payroll, performance, offboarding, and governance audit logs.

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [Requirements](#requirements)
- [Project Structure](#project-structure)
- [Setup & Installation](#setup--installation)
  - [1. Backend (Laravel)](#1-backend-laravel)
  - [2. Frontend (React + Vite)](#2-frontend-react--vite)
  - [3. Start Both Servers](#3-start-both-servers)
- [Environment Variables](#environment-variables)
- [Seeded Test Accounts](#seeded-test-accounts)
- [API Reference](#api-reference)
- [Testing & Quality Checks](#testing--quality-checks)
- [Feature Verification Walkthrough](#feature-verification-walkthrough)
- [License](#license)

---

## Overview

Citadel People Hub is a full-stack HR platform built with **React 19 + TypeScript + Vite** on the frontend and **PHP 8.2+ / Laravel 13 + Sanctum** on the backend, backed by **MySQL 8/9** (with PostgreSQL support via `pdo_pgsql`).

It supports multiple corporate entities, role-scoped access, organizational hierarchy management, a two-stage leave workflow, real-time Server-Sent Events (SSE) synchronization, attendance, payroll, performance, offboarding, document management, and governance audit logs.

---

## Features

- **Multi-entity organization & directory** — entities, departments, and employees with entity-department coupling validation.
- **Reporting hierarchy** — self-referencing manager graph with cycle prevention and upward/downward tree traversal.
- **Two-stage leave workflow** — Manager → HR → Complete, with rejections, actor timestamps, and balance deduction.
- **Real-time synchronization** — SSE stream (`Last-Event-ID` resume) with `BroadcastChannel` tab sync and polling fallback.
- **Role-based access control (RBAC)** — server-side authorization on every endpoint (`401`, `403`, `404`, `422`, `500`).
- **HR modules** — reports, attendance, payroll, offboarding, performance, documents, timesheets, audit logs, notifications.
- **Seeded demo data** — pre-configured test accounts across all roles for instant evaluation.

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, React Bootstrap, Lucide React, Motion |
| Backend | PHP 8.2+, Laravel 13, Sanctum, Eloquent ORM |
| Database | MySQL 8.0+/9.x (PostgreSQL 14+ via `pdo_pgsql`) |
| Real-time | Server-Sent Events (SSE), `BroadcastChannel`, HTTP polling fallback |
| Testing | PHPUnit, Vitest, Testing Library |
| Quality | TypeScript type-check (`tsc --noEmit`) |

---

## Requirements

- **PHP:** 8.2+ (tested on 8.5) with `pdo_mysql` (or `pdo_pgsql`) and `pdo_sqlite` extensions
- **Composer:** 2.x
- **Node.js:** 20.x+ & npm
- **Database:** MySQL 8.0+ / 9.x (or PostgreSQL 14+)

---

## Project Structure

```
Citadel-People-Hub/
├── backend/                 # Laravel 13 JSON API
│   ├── app/
│   │   ├── Http/Controllers/Api/   # API controllers
│   │   ├── Models/                 # Eloquent models
│   │   ├── Repositories/           # Query encapsulation
│   │   ├── Services/               # Business rules (hierarchy, leave, realtime)
│   │   └── Support/RoleAuthorization.php  # Server-side RBAC
│   ├── bootstrap/app.php           # Unified JSON error rendering
│   ├── routes/api.php              # Versioned JSON API routes
│   └── database/                   # Migrations & seeders
├── src/                        # React frontend
│   ├── services/realtimeSync.ts    # SSE client
│   └── hooks/useRealtimeTable.ts   # Realtime table hook
├── dist/                       # Production build output
└── package.json                # Frontend scripts & dependencies
```

---

## Setup & Installation

### 1. Backend (Laravel)

Create the development (and optional test) databases:

```sql
CREATE DATABASE IF NOT EXISTS citadel_people_hub CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS citadel_people_hub_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

Install dependencies, configure the environment, run migrations, and seed:

```bash
cd backend
composer install
cp .env.example .env
php artisan key:generate
php artisan migrate:fresh --seed
```

### 2. Frontend (React + Vite)

From the repository root:

```bash
npm install
cp .env.example .env
```

### 3. Start Both Servers

**Terminal 1 — Backend** (`--no-reload` enables multi-worker `PHP_CLI_SERVER_WORKERS=4` so SSE streaming does not block concurrent API requests):

```bash
cd backend
PHP_CLI_SERVER_WORKERS=4 php artisan serve --no-reload --host=localhost --port=8088
```

**Terminal 2 — Frontend:**

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Environment Variables

### Backend (`backend/.env`)

| Variable | Description | Example |
|----------|-------------|---------|
| `APP_URL` | Base backend URL | `http://localhost:8088` |
| `DB_CONNECTION` | Relational driver (`mysql` or `pgsql`) | `mysql` |
| `DB_HOST` | Database host | `127.0.0.1` |
| `DB_PORT` | Database port (`3306` MySQL / `5432` Postgres) | `3306` |
| `DB_DATABASE` | Application database name | `citadel_people_hub` |
| `DB_USERNAME` / `DB_PASSWORD` | Database credentials | `root` / `` |
| `CORS_ALLOWED_ORIGINS` | Allowed frontend origins | `http://localhost:3000,http://127.0.0.1:3000` |
| `PHP_CLI_SERVER_WORKERS` | Parallel PHP dev workers for SSE + API | `4` |

> To use PostgreSQL instead of MySQL, set `DB_CONNECTION=pgsql`, `DB_PORT=5432`, and provide your PostgreSQL database/user in `backend/.env`.

### Frontend (`.env`)

| Variable | Description | Value |
|----------|-------------|-------|
| `VITE_API_BASE_URL` | Base Laravel server URL | `http://localhost:8088` |
| `VITE_ENABLE_LOCAL_DEMO_AUTH` | Enables quick demo login buttons on sign-in card | `true` (set `false` in production) |

---

## Seeded Test Accounts

All seeded accounts use password: `Password123!`

| Role | Name | Staff ID | Email | Scope & Hierarchy |
|------|------|----------|-------|-------------------|
| `PCCM_SUPER_ADMIN` | Dr. Bukola Adeleke | `CGCC-001` | `dr.adeleke@citadel.ng` | Full HR & Admin oversight across all entities |
| `HR_STAFF` | Sussan Afuwape | `CGCC-007` | `s.afuwape@thecitadelglobal.org` | HR Manager — Stage 2 approvals, all employees, reports |
| `MANAGER` | Pastor Tunde Bakare | `CGCC-000` | `pastor.bakare@citadel.ng` | Executive Lead — supervises `CGCC-002` & `CSOG-001` |
| `MANAGER` | Engr. Femi Olatunji | `CGCC-002` | `femi.olatunji@citadel.ng` | Head of Technology — Stage 1 approvals for `CGCC-003`, `CGCC-004` |
| `EMPLOYEE` (Supervisor) | Nadia Safitri | `CGCC-003` | `nadia@citadel.ng` | Lead Product Designer — supervisor for `CGCC-005` |
| `EMPLOYEE` | Bayu Wirawan | `CGCC-004` | `bayu@citadel.ng` | Standard employee — reports to `Engr. Femi Olatunji` |
| `EMPLOYEE` | Jonathan Tan | `CGCC-005` | `jonathan@citadel.ng` | Standard employee — reports to `Nadia Safitri` |
| `AUDITOR` | Grace Okafor | `CGCC-006` | `grace.okafor@citadel.ng` | Read-only viewer across directory |

Seeded entities & departments include **Citadel Global Community Church (`CGCC`)**, **Citadel School of Government (`CSOG`)**, and **Citadel Holdings (`Holdings`)**.

---

## API Reference

Authenticated routes require `Authorization: Bearer <token>` and return consistent JSON errors: `401 Unauthorized`, `403 Forbidden`, `404 Not Found`, `422 Unprocessable Entity`, and `500 Server Error`.

### Authentication & Realtime

- `GET /api/v1/health` — Public health check
- `POST /api/v1/auth/login` — Authenticate and issue Sanctum bearer token
- `GET /api/v1/auth/user` — Return current user, `effectiveRole`, `isSupervisor`, and direct report count
- `PATCH /api/v1/auth/profile` — Update contact phone & location
- `POST /api/v1/auth/logout` — Revoke bearer token
- `GET /api/v1/realtime/stream` — SSE stream (`?token=...` or Bearer header, supports `Last-Event-ID`)
- `GET /api/v1/realtime/events` — Incremental event polling feed (`?since=<id>`)

### Phase 1: Organization, Directory & Hierarchy

- `GET \| POST /api/v1/entities` — List/create entities (`POST` HR/Admin only)
- `GET \| POST \| PATCH /api/v1/departments` — Coupled entity/department master data (`?entity_id=`)
- `GET /api/v1/employees` — Role-scoped employee directory
- `POST \| PUT\|PATCH \| DELETE /api/v1/employees/{id}` — Employee CRUD (HR/Admin only)
- `GET /api/v1/employees/{id}/hierarchy` — Upward supervisor chain and downward direct reports subtree

### Phase 2: Two-Stage Leave Workflow & Dashboards

- `GET /api/v1/dashboard/summary` — Role-scoped metrics
- `GET /api/v1/leave-requests` — Role-scoped leave list
- `POST /api/v1/leave-requests` — Submit leave (validates date ordering, overlaps, balance)
- `PATCH /api/v1/leave-requests/{id}/status` — Two-stage transitions (`MANAGER` → `HR` → `COMPLETE`, or `Rejected`)
- `GET /api/v1/leave/team-calendar` — Team leave schedule scoped by reporting authority
- `GET /api/v1/leave/categories`, `GET /api/v1/leave/balances`, `POST /api/v1/leave/entitlements`

### Additional HR Modules & Reporting

- `GET /api/v1/reports/{workforce,leave-utilization,attendance-summary,recruitment-summary}` — HR/Admin only
- `/api/v1/attendance/*`, `/api/v1/payroll/*`, `/api/v1/offboarding/*`, `/api/v1/performance/*`
- `/api/v1/documents/*`, `/api/v1/timesheets/*`, `/api/v1/audit-logs`, `/api/v1/notifications/*`

---

## Testing & Quality Checks

```bash
# Backend PHPUnit tests (SQLite in-memory via phpunit.xml)
cd backend && php artisan test

# Backend PHPUnit tests against real MySQL test database
cd backend && DB_CONNECTION=mysql DB_HOST=127.0.0.1 DB_PORT=3306 \
  DB_DATABASE=citadel_people_hub_test DB_USERNAME=root DB_PASSWORD="" php artisan test

# Frontend TypeScript check, Vitest suite, and production build
npm run lint && npx vitest run && npm run build
```

---

## Feature Verification Walkthrough

1. **Hierarchy Cycle Prevention & Tree Traversal (Phase 1)**
   - Sign in as **Dr. Bukola Adeleke** (`dr.adeleke@citadel.ng`).
   - Open **Employee Directory**, select **Jonathan Tan** (`CGCC-005`), and confirm the upward chain (`Jonathan Tan → Nadia Safitri → Engr. Femi Olatunji → Pastor Tunde Bakare`) and downward direct reports under **Engr. Femi Olatunji**.
   - Attempt to set `Pastor Tunde Bakare` (`CGCC-000`) to report to `Jonathan Tan` (`CGCC-005`); the backend rejects the circular line with HTTP `422`.

2. **Entity-Coupled Department Dropdowns (Phase 1)**
   - Open **Add Employee**, switch Entity between **CGCC** and **CSOG**, and verify only departments belonging to that entity appear.
   - A mismatched `entityId` + `departmentId` to `POST /api/v1/employees` returns HTTP `422`.

3. **Two-Stage Leave Workflow & Real-Time Updates (Phase 2)**
   - Sign in as **Bayu Wirawan** (`bayu@citadel.ng`) and submit an Annual Leave request. Verify overlap and insufficient-balance requests are rejected with `422`.
   - Open a second tab signed in as **Engr. Femi Olatunji** (`femi.olatunji@citadel.ng`). Bayu's pending request appears in real time via SSE. Click **Approve & Forward to HR** — status transitions to `Pending Review` at Stage 2 (`HR`).
   - Verify **Engr. Femi Olatunji** cannot approve Stage 2 (`HR`) or access `/api/v1/reports/workforce` (`403 Forbidden`).
   - Sign in as **Sussan Afuwape** (`s.afuwape@thecitadelglobal.org`), approve Stage 2 (`Approved` / `COMPLETE`), and confirm Bayu's balance deducts and his view updates automatically.
   - Repeat with a rejection at Stage 1 or Stage 2 and verify the `Stopped at Stage 1` / `Stopped at Stage 2` banner.

---

## Developer & Intellectual Property

Originally designed, developed and authored by:

**Vincent Agber**

Original GitHub Repository:
https://github.com/vincentagber/Citadel-People-Hub

Copyright © 2026 Vincent Agber.
All Rights Reserved.

This project is protected by its applicable
software licence and intellectual property rights.

For authorized modifications, commercial
licensing, or redistribution permissions,
contact the original developer.

**Original Developer: Vincent Agber**

---

## License

MIT