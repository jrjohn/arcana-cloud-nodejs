# Inter-layer gRPC access control

Applies to layered deployments with `COMMUNICATION_PROTOCOL=grpc`
(controller → service → repository).

## Configuration

| Variable | Required on | Notes |
|---|---|---|
| `GRPC_SHARED_SECRET` | controller, service, repository | Same value on all three layers, at least 32 characters. No default: a layered gRPC process refuses to start without it. |

Generate one per environment and store it in your secret manager, e.g.:

```bash
openssl rand -hex 32
```

- Docker Compose (`deploy/docker/docker-compose.layered.yml`): export `GRPC_SHARED_SECRET` before `docker compose up`; compose refuses to interpolate without it.
- Kubernetes: put it in a `Secret` and reference it with `secretKeyRef` (see `deployment/kubernetes/ci/kind-ci-grpc.yaml`).

## Behaviour

- Each gRPC client attaches the secret to every call in the `x-internal-auth` metadata header.
- Each gRPC server verifies it with a constant-time comparison and answers `UNAUTHENTICATED` otherwise.
- gRPC ports are not published to the host; they are reachable only on the internal compose network / ClusterIP services. Only the controller's HTTP port is exposed.
- `GetUserTokens` returns token metadata only (id, type, expiry, client info, revoked flag, timestamps); token values are never returned by any layer.

## Rotation

Set the new value on all layers and restart them together (the secret is read once at start-up).

## Follow-ups

- Optional mTLS between layers (no certificate mechanism exists in the repo yet).
- Store hashes of access/refresh tokens instead of raw values (lookups by token would hash the presented value first; requires a data migration).
