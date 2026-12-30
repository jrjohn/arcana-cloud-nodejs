
# Arcana Cloud Node.js: Enterprise TypeScript Microservices Platform

![Node.js](.github/badges/node-js-22-339933-8ac3a285.svg)
![TypeScript](.github/badges/typescript-6-0-3-3178c6-cea4c816.svg)
![Express](.github/badges/express-5-3-0-000000-f573fa63.svg)
![gRPC](.github/badges/grpc-1-14-7-4285f4-bcfa5f88.svg)
![InversifyJS](.github/badges/inversifyjs-8-3-1-ff6b6b-60cc2ffe.svg)
![Events](.github/badges/events-domain-events-9b59b6-e4770ddd.svg)
![code style](.github/badges/code-style-eslint-4b32c3-b90f756b.svg)
![license](.github/badges/license-mit-green-ea4c54b5.svg)

<!-- agent-managed badges START -->
<p align="center">
  <a href="https://arcana.boo/sonarqube/dashboard?id=node-app"><img src=".github/badges/quality-gate-ok-brightgreen-7365c32e.svg" alt="Quality Gate"></a>
  <a href="https://arcana.boo/jenkins/job/node-app-pipeline-mb/job/main/"><img src=".github/badges/build-passing-brightgreen-f2a434e1.svg" alt="Build"></a>
</p>
<!-- agent-managed badges END -->
<!-- arch-rank START -->
<p align="center">
  <img src=".github/badges/arch-qube-100-100-blue-2f391344.svg" alt="arch-qube">
  <img src=".github/badges/grade-a-brightgreen-1f1e6c73.svg" alt="Grade">
  <img src=".github/badges/arch-gate-pass-brightgreen-887cab17.svg" alt="Architecture Gate">
</p>
<!-- arch-rank END -->

TypeScript cloud platform template with **InversifyJS dependency injection**, **domain events**, and a Controller → Service → Repository layering that runs in one process or as three containers talking gRPC or HTTP. Every item in the feature tables below is wired into the running server and covered by tests, unless it is marked Experimental; the machine-checked mapping is [`docs/readme-claims.yaml`](docs/readme-claims.yaml) (arch-qube rule `readme-claims`).

## Start here

| Task | Command / rule |
|---|---|
| AI coding agents (Claude Code, Codex, Cursor, Copilot, Gemini) | Read [`AGENTS.md`](AGENTS.md) first — it is the single source of the layering rules. A task is not done until `tools/arch-check.sh` exits 0. |
| New product | `tools/new-app.sh <app-name> <dest-dir>` — copies the full layered skeleton + `AGENTS.md` + checks and installs the git hooks. Do **not** copy individual folders into a new project: the rules and checks would not come along. |
| New feature | `tools/new-feature.sh <FeatureName>` |
| Fresh clone of this repo | Run `tools/install-hooks.sh` once (git does not install hooks on clone). |
| Architecture check | `tools/arch-check.sh` — needs Docker only; pulls the pinned arch-qube image (version in `tools/arch-qube.version`, kept current by Renovate) from public ghcr.io, no login. No Docker: use the `pipx` command in `AGENTS.md`. |
| No CI server needed | Run `tools/arch-check.sh` before every commit/PR (AI agents must run it before reporting done). If you do have CI, wire the same script in. |

## Overview

Built on **Node.js 22+** and **TypeScript 6.x** with dual-protocol layer communication and
**InversifyJS** for type-safe dependency injection.

Earlier versions of this README published throughput / latency figures, gRPC speed-ups
("1.80x", "2.32x"), test counts and a self-assigned "9.5/10" rating with no reproducible
measurement behind them; they were removed on 2026-12-10. The programs in
`tests/benchmark/` add fixed, assumed network delays (for example 1 ms for HTTP and 0.5 ms for
gRPC), so their output is not a measurement of the two protocols.

> **Sister Project**: [Arcana Cloud Python](https://github.com/jrjohn/arcana-cloud-python) - Flask/gRPC implementation

---

## Architecture

### Clean 3-Layer Architecture with Dependency Injection

```mermaid
graph TB
    subgraph Client
        WEB["Web Browser"]
        MOBILE["Mobile App"]
        API["API Client"]
    end

    subgraph DI["InversifyJS Container"]
        TOKENS["DI Tokens"]
        CONTAINER["Container Config"]
    end

    subgraph Controller
        CTRL["Express.js REST API"]
        AUTH["JWT Authentication"]
        VALID["Zod Validation"]
        RATE["Rate Limiting"]
    end

    subgraph Service
        USER_SVC["User Service"]
        AUTH_SVC["Auth Service"]
        TOKEN_SVC["Token Service"]
    end

    subgraph Repository
        USER_REPO["User Repository"]
        TOKEN_REPO["Token Repository"]
    end

    subgraph Data
        MYSQL[("MySQL 8.0")]
        REDIS[("Redis 7.x")]
    end

    WEB --> CTRL
    MOBILE --> CTRL
    API --> CTRL
    CTRL --> AUTH
    AUTH --> VALID
    VALID --> RATE
    DI --> CTRL
    DI --> USER_SVC
    DI --> AUTH_SVC
    DI --> USER_REPO
    RATE --> USER_SVC
    RATE --> AUTH_SVC
    AUTH_SVC --> TOKEN_SVC
    USER_SVC --> USER_REPO
    TOKEN_SVC --> TOKEN_REPO
    USER_REPO --> MYSQL
    TOKEN_REPO --> MYSQL
    AUTH_SVC --> REDIS
    TOKEN_SVC --> REDIS

    style DI fill:#FF6B6B,color:#fff
    style CTRL fill:#339933,color:#fff
    style USER_SVC fill:#3178C6,color:#fff
    style AUTH_SVC fill:#3178C6,color:#fff
    style USER_REPO fill:#4285F4,color:#fff
    style TOKEN_REPO fill:#4285F4,color:#fff
    style MYSQL fill:#00758F,color:#fff
    style REDIS fill:#DC382D,color:#fff
```

### Communication Flow

```mermaid
flowchart LR
    subgraph "Protocol Selection"
        ENV[Environment Config]
        FACTORY[Communication Factory]
    end

    subgraph "Implementations"
        DIRECT["Direct Call"]
        HTTP["HTTP REST + JSON"]
        GRPC["gRPC + Protobuf"]
    end

    ENV -->|COMMUNICATION_PROTOCOL| FACTORY
    FACTORY -->|monolithic| DIRECT
    FACTORY -->|layered + http| HTTP
    FACTORY -->|layered + grpc| GRPC

    DIRECT -->|in-process| SVC[Service Layer]
    HTTP -->|network + JSON serialization| SVC
    GRPC -->|network + binary| SVC

    style GRPC fill:#4285F4,color:#fff
    style DIRECT fill:#339933,color:#fff
    style HTTP fill:#FF6B6B,color:#fff
```

---

## Dependency Injection

### InversifyJS Integration

The project uses **InversifyJS** for enterprise-grade dependency injection with type-safe tokens and constructor injection.

```mermaid
graph TB
    subgraph "DI Container"
        TOKENS["Symbol Tokens"]
        CONTAINER["Container"]
        RESOLVE["resolve<T>()"]
    end

    subgraph "Bindings"
        PRISMA["PrismaClient"]
        REPOS["Repositories"]
        SVCS["Services"]
        COMM["Communication"]
    end

    TOKENS --> CONTAINER
    CONTAINER --> RESOLVE
    CONTAINER --> PRISMA
    CONTAINER --> REPOS
    CONTAINER --> SVCS
    CONTAINER --> COMM

    style TOKENS fill:#FF6B6B,color:#fff
    style CONTAINER fill:#FF6B6B,color:#fff
```

### DI Features

| Feature | Implementation |
|---------|----------------|
| **Token System** | Type-safe Symbols for each dependency |
| **Injection** | Constructor injection with `@inject` decorator |
| **Decorators** | `@injectable` for all services and repositories |
| **Scope** | Singleton scope by default |
| **Environment-Aware** | Different bindings for Direct/HTTP/gRPC |

### Usage Example

```typescript
// Define tokens
export const TOKENS = {
  UserService: Symbol.for('UserService'),
  UserRepository: Symbol.for('UserRepository'),
  PrismaClient: Symbol.for('PrismaClient'),
};

// Injectable service
@injectable()
export class UserServiceImpl implements IUserService {
  constructor(
    @inject(TOKENS.UserRepository) private userRepository: IUserRepository
  ) {}
}

// Resolve dependency
import { resolve, TOKENS } from './di/index.js';
const userService = resolve<IUserService>(TOKENS.UserService);
```

---

## Event-Driven Architecture

### Domain Events System

The platform implements a **production-grade event-driven architecture** with persistent storage, idempotency, schema validation, and multi-instance coordination via Redis pub/sub.

```mermaid
graph TB
    subgraph Services
        AUTH["Auth Service"]
        USER["User Service"]
    end

    subgraph "Event Bus (DI Integrated)"
        VALID["Zod Validation"]
        IDEMP["Idempotency Check"]
        PUBLISH["publish()"]
        MIDDLEWARE["Middleware Chain"]
    end

    subgraph Storage
        REDIS[("Redis")]
        MYSQL[("MySQL")]
    end

    subgraph "Event Handlers"
        AUDIT["Audit Handler"]
        SECURITY["Security Handler"]
        USER_H["User Handler"]
    end

    subgraph "Background Jobs"
        BULLMQ["BullMQ Queue"]
        WORKER["Event Workers"]
        DLQ["Dead Letter Queue"]
    end

    subgraph "Multi-Instance"
        PUBSUB["Redis Pub/Sub"]
        INST2["Instance 2"]
        INST3["Instance N"]
    end

    AUTH -->|Events| VALID
    USER -->|Events| VALID
    VALID --> IDEMP
    IDEMP -->|Claim| REDIS
    IDEMP --> PUBLISH
    PUBLISH --> MIDDLEWARE
    PUBLISH -->|Audit Log| MYSQL
    PUBLISH -->|Pub/Sub| PUBSUB
    PUBSUB --> INST2
    PUBSUB --> INST3
    MIDDLEWARE --> AUDIT
    MIDDLEWARE --> SECURITY
    MIDDLEWARE --> USER_H
    MIDDLEWARE -->|Async| BULLMQ
    BULLMQ --> WORKER
    WORKER -->|Failed| DLQ
    SECURITY -->|Metrics| REDIS

    style VALID fill:#3498DB,color:#fff
    style IDEMP fill:#E74C3C,color:#fff
    style PUBLISH fill:#9B59B6,color:#fff
    style REDIS fill:#DC382D,color:#fff
    style MYSQL fill:#00758F,color:#fff
    style PUBSUB fill:#DC382D,color:#fff
```

### Event Structure

Events include versioning and idempotency keys for production reliability:

```typescript
interface DomainEvent<T> {
  eventId: string;        // UUID for idempotency
  type: string;           // e.g., 'user.registered'
  version: number;        // Schema version for evolution
  occurredAt: Date;
  correlationId?: string; // Request tracing
  causationId?: string;   // Event chain tracking
  payload: T;             // Typed, validated payload
}
```

### Event Types

| Event | Trigger | Handlers | Version |
|-------|---------|----------|---------|
| `user.registered` | User registration | Audit, welcome email job (*) | v1 |
| `user.logged_in` | Successful login | Audit | v1 |
| `user.logged_out` | User logout | Audit | v1 |
| `user.password_changed` | Password change | Audit, notification email job (*) | v1 |
| `user.status_changed` | Status update | Audit, notification email job on suspension (*) | v1 |
| `user.verified` | Verification by an administrator | Audit | v1 |
| `token.all_revoked` | All tokens of a user revoked | Audit | v1 |
| `security.rate_limit_exceeded` | Request rejected by a rate limiter (the first 50 per address and window) | Audit, Security Metrics | v1 |
| `security.alert` | 10 (`high`) and 50 (`critical`) rejected requests of one address, once per hour each | Audit, webhook to `SECURITY_WEBHOOK_URL` | v1 |

(*) **Experimental**: the job is queued and processed, but this template has no mail provider: it logs
`Email not sent` and sends nothing. Add the provider call in `src/tasks/background.tasks.ts`.

`changedBy` in `user.status_changed` is the id of the administrator who made the change; `userId` is the changed user.

### Event Bus Features

| Feature | Description | Storage |
|---------|-------------|---------|
| **Idempotency** | Duplicate event prevention via UUID, across instances and restarts | Redis (24hr TTL) |
| **Audit Log** | Persistent event history without passwords and tokens | MySQL |
| **Security Metrics** | Rate limit tracking per IP address | Redis (1hr TTL) |
| **Pub/Sub** | Multi-instance event distribution to handlers with `scope: 'cluster'` | Redis |
| **Schema Validation** | Zod validation when an event is created | In-memory |
| **Versioning** | Schema version in every event | Event payload |
| **DI Integration** | InversifyJS injectable | Container |
| **Dead Letter Queue** | Failed event recovery by an administrator | BullMQ |

### When Something Fails

- **MySQL is unreachable**: the request is not affected. The audit entry waits in Redis and is retried
  with growing pauses for about 17 minutes, also after a restart; after that a replay (below) retries it.
- **An async handler fails**: three attempts, then the event is kept in the dead letter queue.
  If an event has several async handlers, it is retried only when all of them fail.
- **Redis is unreachable, refuses writes or is not configured**: requests and the audit log still work, but a
  failed audit write is only logged. Duplicates and rate limits are tracked per process, and there are no async handlers.

An administrator replays failed events and audit entries (at most `limit`, default 100, maximum 500):

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/api/v1/admin/events
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/admin/events/replay?limit=100"
```

A sync handler runs once, in the instance that published the event. With `scope: 'cluster'` it runs in
every instance, for example to clear a local cache; it gets the event without credentials.
Async handlers run in one of the instances.

### Usage Example

```typescript
import { getEventBus, Events, EventValidationError } from './events/index.js';

// Events are validated with Zod schemas
try {
  await getEventBus().publish(
    Events.userRegistered({
      userId: user.id,
      username: user.username,
      email: user.email  // Validated as email format
    })
  );
} catch (error) {
  if (error instanceof EventValidationError) {
    console.error('Invalid event payload:', error.errors);
  }
}

// DI integration
import { resolve, TOKENS } from './di/index.js';
const eventBus = resolve<EventBus>(TOKENS.EventBus);

// Query audit logs (async with database)
const { items, total } = await queryAuditLogAsync({
  eventType: 'user.registered',
  fromDate: new Date('2024-01-01'),
  limit: 100
});

// Get security metrics from Redis (last hour)
const metrics = await getSecurityMetricsAsync();
console.log('Rate limit violations:', metrics.rateLimitHits);

// React in every instance, e.g. clear a local cache
getEventBus().on('user.status_changed', (event) => cache.delete(event.payload.userId), { scope: 'cluster' });
```

---

## Deployment Modes

### Overview

```mermaid
graph TB
    subgraph "Monolithic"
        M_ALL["Single Process"]
        M_DB[(MySQL)]
        M_ALL --> M_DB
    end

    subgraph "Layered"
        L_CTRL["Controller :3000"]
        L_SVC["Service :50051"]
        L_REPO["Repository :50052"]
        L_DB[(MySQL)]
        L_CTRL -->|gRPC| L_SVC -->|gRPC| L_REPO --> L_DB
    end

    subgraph "Kubernetes (kind, CI)"
        K_CTRL["Controller"]
        K_SVC["Service"]
        K_REPO["Repository"]
        K_DB[(MySQL)]
        K_CTRL -->|gRPC| K_SVC -->|gRPC| K_REPO --> K_DB
    end

    style M_ALL fill:#339933,color:#fff
    style L_CTRL fill:#339933,color:#fff
    style L_SVC fill:#3178C6,color:#fff
    style L_REPO fill:#4285F4,color:#fff
    style K_CTRL fill:#339933,color:#fff
    style K_SVC fill:#3178C6,color:#fff
    style K_REPO fill:#4285F4,color:#fff
```

### Mode Comparison

| Mode | Containers | Protocol | Scaling | Use Case |
|------|------------|----------|---------|----------|
| **Monolithic** | 1 | Direct | Vertical | Development, Small Apps |
| **Layered** | 3 | gRPC or HTTP | Per-layer | Medium Scale (private network only) |
| **Kubernetes** | 3 layer Deployments | gRPC | Per-layer | Validated on a kind cluster in CI (`deployment/kubernetes/ci/kind-ci-grpc.yaml`); no production HA manifests or service mesh are provided |

gRPC between the layers requires `GRPC_SHARED_SECRET` (the same value, 32 characters or more, in all
three processes), but is not encrypted; HTTP between the layers forwards the caller's access token.
Keep the service and repository ports on a private network.

---

## Testing

### Test Results

Measured 2026-12-10 with the CI command (`docker compose -f docker-compose.test.yml run test`,
i.e. `vitest run --coverage`):

| Measure | Result |
|---|---|
| Test files | 45 passed |
| Tests | 712 passed |
| Line coverage (`src/`) | 89.8% |
| Branch coverage | 80.6% |

`tests/database/` (real MySQL, `npm run test:db`) is not part of this run.

Jenkins additionally runs Layered HTTP, Layered gRPC and kind-cluster gRPC integration stages.

### Running Tests

```bash
# Start the test database and create its tables
npm run db:test:up

# Run all tests
npm run test:all

# Run unit tests only
npm run test:vitest -- --run tests/unit

# Run integration tests
npm run test:integration

# Run database tests
npm run test:db

# Run system tests: they start the compiled server against a real MySQL and Redis; both must be empty
SYSTEM_TEST_DATABASE_URL="mysql://user:pass@localhost:3306/system_test?allowPublicKeyRetrieval=true" \
SYSTEM_TEST_REDIS_URL="redis://localhost:6379/9" npm run test:system

# Run what CI runs (unit, integration and system tests), with its own MySQL and Redis
docker compose -f docker-compose.test.yml run --build --rm test
docker compose -f docker-compose.test.yml down -v

# Run with coverage
npm run test:coverage

# View HTML test report
open docs/test-reports/test-report.html
```

---

## Request Flow

### Authentication Flow

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant CTRL as Controller
    participant AUTH as Auth Service
    participant REPO as Repository
    participant DB as MySQL

    C->>CTRL: POST /api/v1/auth/login
    CTRL->>CTRL: Validate Request (Zod)
    CTRL->>AUTH: login(credentials)
    AUTH->>REPO: findByEmail(email)
    REPO->>DB: SELECT * FROM users
    DB-->>REPO: User Record
    REPO-->>AUTH: User Entity
    AUTH->>AUTH: Verify Password (bcrypt)
    AUTH->>AUTH: Generate JWT Tokens
    AUTH->>REPO: createToken(tokenData)
    REPO->>DB: INSERT INTO oauth_tokens
    AUTH->>DB: Audit user.logged_in
    AUTH-->>CTRL: AuthResult
    CTRL-->>C: { user, tokens }
```

### Protected Resource Flow

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant CTRL as Controller
    participant MW as Middleware
    participant SVC as User Service
    participant REPO as Repository
    participant DB as MySQL

    C->>CTRL: GET /api/v1/users/:id
    Note over CTRL: Authorization: Bearer <token>
    CTRL->>MW: tokenRequired()
    MW->>MW: Verify JWT
    MW->>MW: Attach user to request
    MW-->>CTRL: Authorized
    CTRL->>SVC: getUserById(id)
    SVC->>REPO: findById(id)
    REPO->>DB: SELECT * FROM users WHERE id = ?
    DB-->>REPO: User Record
    REPO-->>SVC: User Entity
    SVC-->>CTRL: UserPublic
    CTRL-->>C: { success: true, data: user }
```

---

## Technology Stack

### Architecture Components

```mermaid
graph LR
    subgraph Runtime
        NODE["Node.js 22+"]
        TS["TypeScript 6.0"]
    end

    subgraph Web
        EXPRESS["Express.js 5.x"]
        HELMET["Helmet"]
        CORS["CORS"]
    end

    subgraph DI
        INVERSIFY["InversifyJS 8.x"]
        REFLECT["reflect-metadata"]
    end

    subgraph Communication
        GRPC["gRPC 1.12"]
        PROTO["Protocol Buffers"]
        AXIOS["Axios"]
    end

    subgraph DataLayer
        PRISMA["Prisma 7.x"]
        MYSQL[("MySQL 8.0")]
        REDIS[("Redis 7.x")]
    end

    subgraph Security
        JWT["JWT"]
        BCRYPT["bcrypt"]
        ZOD["Zod"]
    end

    subgraph Jobs
        BULLMQ["BullMQ"]
        IOREDIS["ioredis"]
    end

    subgraph Events
        EVENTBUS["Event Bus"]
        DOMAIN["Domain Events"]
    end

    NODE --> EXPRESS
    EXPRESS --> INVERSIFY
    INVERSIFY --> GRPC
    GRPC --> PRISMA
    PRISMA --> MYSQL
    TS --> ZOD
    ZOD --> JWT
    BULLMQ --> REDIS

    style NODE fill:#339933,color:#fff
    style TS fill:#3178C6,color:#fff
    style INVERSIFY fill:#FF6B6B,color:#fff
    style GRPC fill:#4285F4,color:#fff
    style MYSQL fill:#00758F,color:#fff
    style REDIS fill:#DC382D,color:#fff
```

### Stack Details

| Layer | Component | Version | Purpose |
|-------|-----------|---------|---------|
| **Runtime** | Node.js | 22+ | Native TypeScript execution |
| **Language** | TypeScript | 6.0+ | Type-safe development |
| **DI** | InversifyJS | 8.x | Dependency injection |
| **Web** | Express.js | 5.x | HTTP REST framework |
| **RPC** | @grpc/grpc-js | 1.12+ | gRPC communication |
| **ORM** | Prisma | 7.x | Type-safe database access |
| **Database** | MySQL | 8.0 | Primary data store |
| **Cache** | Redis | 7.x | Queues, locks, event state |
| **Validation** | Zod | 4.x | Runtime type validation |
| **Auth** | jsonwebtoken | 9.x | JWT authentication |
| **Jobs** | BullMQ | 5.x | Distributed job queues |
| **Testing** | Vitest | 5.x | Unit & integration testing |

---

## Project Structure

```mermaid
graph TB
    subgraph src
        DI[di]
        CTRL[controllers]
        SVC[services]
        REPO[repositories]
        COMM[communication]
        MW[middleware]
        MODELS[models]
        SCHEMAS[schemas]
        TASKS[tasks]
        UTILS[utils]
        CONFIG[config.ts]
        APP[app.ts]
    end

    subgraph Supporting
        PRISMA[prisma]
        TESTS[tests]
        DOCKER[deploy/docker]
        K8S[deploy/k8s]
        DOCS[docs]
    end

    DI --> CTRL
    DI --> SVC
    DI --> REPO
    DI --> COMM
    CTRL --> SVC
    SVC --> REPO
    SVC --> COMM
    REPO --> COMM
    CTRL --> MW
    MW --> SCHEMAS
    SVC --> MODELS
    REPO --> MODELS
    APP --> CTRL

    style DI fill:#FF6B6B,color:#fff
    style CTRL fill:#339933,color:#fff
    style SVC fill:#3178C6,color:#fff
    style REPO fill:#4285F4,color:#fff
    style COMM fill:#9B59B6,color:#fff
```

### Directory Layout

```
arcana-cloud-nodejs/
├── src/                          # Application source code
│   ├── di/                       # Dependency injection (InversifyJS)
│   │   ├── tokens.ts             # DI token symbols
│   │   ├── container.ts          # Container configuration
│   │   └── index.ts              # DI exports
│   ├── controllers/              # HTTP request handlers
│   ├── services/                 # Business logic layer
│   │   └── implementations/      # @injectable service classes
│   ├── dao/                      # Data access layer (DAO)
│   │   └── implementations/      # @injectable repository classes
│   ├── communication/            # Protocol abstraction (Direct/HTTP/gRPC)
│   │   └── implementations/      # @injectable communication classes
│   ├── middleware/               # Auth, validation, rate-limit
│   ├── models/                   # Domain entities
│   ├── schemas/                  # Zod validation schemas
│   ├── tasks/                    # BullMQ job processing
│   ├── events/                   # Event-driven architecture
│   │   ├── domain-events.ts      # Event types, Zod schemas, factories
│   │   ├── event-bus.ts          # Central dispatcher (DI integrated)
│   │   ├── event-store.ts        # Persistent storage (Redis/MySQL)
│   │   └── handlers/             # Event handlers (audit, security, user)
│   ├── utils/                    # Helpers, logger, exceptions
│   ├── config.ts                 # Centralized configuration
│   └── app.ts                    # Express application
├── docs/                         # Documentation
│   ├── test-reports/             # Test reports (HTML, JSON)
│   ├── architecture/             # Architecture docs
│   └── benchmarks/               # Output of the benchmark programs (assumed delays, not measurements)
├── deploy/                       # Deployment configurations
│   ├── docker/                   # Dockerfiles & compose files
│   └── k8s/                      # Kubernetes manifests
├── tests/                        # Test suites
│   ├── unit/                     # Unit tests (478 tests)
│   │   ├── di/                   # DI container tests
│   │   ├── services/             # Service tests
│   │   ├── repositories/         # DAO tests
│   │   ├── communication/        # Communication tests
│   │   ├── events/               # Event system tests (32 tests)
│   │   └── middleware/           # Middleware tests
│   ├── integration/              # Integration tests (60 tests)
│   └── system/                   # Compiled server with real MySQL and Redis
├── prisma/                       # Database schema
├── vitest.config.ts              # Vitest configuration
├── vitest.config.db.ts           # Database test configuration
└── package.json                  # Dependencies & scripts
```

---

## Quick Start

### Prerequisites
- Node.js 22+
- Docker & Docker Compose
- MySQL 8.0 (or use Docker)

### Development Setup

```bash
# Clone repository
git clone https://github.com/jrjohn/arcana-cloud-nodejs.git
cd arcana-cloud-nodejs

# Install dependencies
npm install
npx prisma generate

# Setup environment
cp .env.example .env
echo "JWT_SECRET=$(openssl rand -hex 32)" >> .env   # no default; the compose files read it too

# Start database and wait until it is ready
docker compose up -d --wait db redis

# Create the tables (this template has no migration files; add them with `npx prisma migrate dev`)
npx prisma db push

# Start development server
npm run dev
```

The API is at http://localhost:3000/health. To run the compiled server instead: `npm run build && npm start`.

### Docker Deployments

```bash
# Monolithic: builds the image, creates the tables, starts the server on port 3000
npm run docker:dev

# Layered (gRPC): needs a second secret; stop the monolithic one first (same port)
docker compose down
echo "GRPC_SHARED_SECRET=$(openssl rand -hex 32)" >> .env
npm run docker:layered

# Or use docker compose directly
docker compose --env-file .env -f deploy/docker/docker-compose.layered.yml up -d
```

---

## Configuration

All configuration is centralized in `src/config.ts` with Zod validation:

```typescript
// Environment Variables
PORT=3000                              # Server port
NODE_ENV=development                   # Environment
DATABASE_URL=mysql://...               # MySQL connection
REDIS_URL=redis://localhost:6379       # Redis connection

// Deployment
DEPLOYMENT_MODE=monolithic             # monolithic|layered|microservices
DEPLOYMENT_LAYER=monolithic            # monolithic|controller|service|repository
COMMUNICATION_PROTOCOL=grpc            # grpc|http|direct

// Service URLs (for layered/microservices)
SERVICE_URLS=localhost:50051           # Service layer gRPC
REPOSITORY_URLS=localhost:50052        # Repository layer gRPC

// Security
JWT_SECRET=                            # JWT signing key, no default: openssl rand -hex 32
JWT_ACCESS_EXPIRES_IN=1h               # Access token TTL
JWT_REFRESH_EXPIRES_IN=30d             # Refresh token TTL
GRPC_SHARED_SECRET=                    # Layered gRPC only: shared by the layers, 32 characters or more

// Events
SECURITY_WEBHOOK_URL=                  # Optional: receives security alerts (POST, JSON)
```

The server does not start when `JWT_SECRET` is missing, shorter than 32 characters (64 with
`NODE_ENV=production`) or an example value. Only with `NODE_ENV=development` or `testing` may it
stay unset; the process then uses a random value, logs a warning, and sessions end at restart.
Layered deployments run several processes, so they always need the same explicit value.

---

## API Endpoints

### Authentication
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/v1/auth/register` | Register new user |
| POST | `/api/v1/auth/login` | Login & get tokens |
| POST | `/api/v1/auth/logout` | Revoke current token |
| POST | `/api/v1/auth/refresh` | Refresh access token |

### Users (Protected)
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/v1/users` | List users (paginated) |
| GET | `/api/v1/users/:id` | Get user by ID |
| PUT | `/api/v1/users/:id` | Update user |
| DELETE | `/api/v1/users/:id` | Delete user |
| PUT | `/api/v1/users/:id/password` | Change password |

### Events (ADMIN only)
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/v1/admin/events` | Pending events, dead letters, failed audit entries |
| POST | `/api/v1/admin/events/replay` | Replay dead letters and failed audit entries |

### Health
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/health` | Service health check |
| GET | `/health/ready` | Readiness probe: 200 while MySQL and Redis answer, otherwise 503 |
| GET | `/health/live` | Liveness probe: only the process itself |

`/health/ready` (also `/ready`) names the dependency that is down, and answers within 2 seconds
even if a dependency hangs, so give the probe `timeoutSeconds: 3` or more. Redis is only checked when
`REDIS_URL` is set. In a layered deployment each layer checks its own connections, not the next layer.
Requests still work without Redis (see [When Something Fails](#when-something-fails)), but the instance
is taken out of the load balancer until Redis is back; use `/health/live` as the readiness probe if you do not
want that. The health endpoints are not rate limited.

---

## Security Features

```mermaid
graph TB
    subgraph Authentication
        JWT["JWT HS256"]
        ACCESS["Access Token 1h"]
        REFRESH["Refresh Token 30d"]
        BCRYPT["bcrypt 12 rounds"]
    end

    subgraph Authorization
        RBAC["Role-Based Access"]
        ADMIN["ADMIN"]
        USER["USER"]
    end

    subgraph Protection
        HELMET["Helmet Headers"]
        CORS["CORS"]
        RATE["Rate Limiting"]
        ZOD["Input Validation"]
    end

    JWT --> ACCESS
    JWT --> REFRESH
    BCRYPT --> JWT
    RBAC --> ADMIN
    RBAC --> USER
    HELMET --> RBAC
    CORS --> RBAC
    RATE --> RBAC
    ZOD --> RBAC

    style JWT fill:#E74C3C,color:#fff
    style RBAC fill:#3498DB,color:#fff
    style HELMET fill:#2ECC71,color:#fff
```

### Security Summary

| Feature | Implementation |
|---------|----------------|
| Authentication | JWT (HS256) with access/refresh tokens |
| Password | bcrypt with 12 salt rounds |
| Authorization | Role-based (ADMIN, USER); admin-only routes via `roleRequired` |
| Validation | Zod schemas on all inputs |
| Headers | Helmet.js security headers |
| Rate Limiting | 100 req/hour global, 5/15min auth |
| CORS | Configurable allowed origins |

---

## Recommendations

```mermaid
graph TD
    START[Choose Deployment] --> Q1{Scale?}
    Q1 -->|Small| MONO["Monolithic + Direct"]
    Q1 -->|Medium| LAYER["Layered + gRPC"]
    Q1 -->|Large| K8S["Kubernetes + gRPC"]

    MONO --> DEV[Development]
    LAYER --> PROD[Production]
    K8S --> ENT[Enterprise]

    style MONO fill:#339933,color:#fff
    style LAYER fill:#3178C6,color:#fff
    style K8S fill:#326CE5,color:#fff
```

| Scenario | Deployment | Protocol |
|----------|------------|----------|
| Development | Monolithic | Direct |
| Small Production | Monolithic | Direct |
| Medium Scale | Layered | gRPC |
| Large Scale | Kubernetes | gRPC |
| External APIs | Any | HTTP |

---

## License

MIT License

---

## Contributing

1. Fork the repository
2. Create feature branch (`git checkout -b feature/amazing`)
3. Commit changes (`git commit -m 'Add amazing feature'`)
4. Push branch (`git push origin feature/amazing`)
5. Open Pull Request
