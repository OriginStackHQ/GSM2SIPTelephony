# Pagination

Every list endpoint uses Plivo-style `limit`/`offset` pagination.

| Query    | Default | Range                                        |
| -------- | ------- | -------------------------------------------- |
| `limit`  | `20`    | `1`–`20` (values above 20 are clamped to 20) |
| `offset` | `0`     | `≥ 0`                                        |

## Envelope

```json
{
  "api_id": "5f0c…",
  "meta": {
    "limit": 20,
    "offset": 0,
    "total_count": 42,
    "next": "/v1/calls?limit=20&offset=20",
    "previous": null
  },
  "objects": []
}
```

- `api_id` is a fresh UUID per response.
- `next`/`previous` are relative URLs (including the active filters) or `null` at the ends.
- `objects` is the page of resources.

## Paginated endpoints

| Endpoint                           | Filters                                 |
| ---------------------------------- | --------------------------------------- |
| `GET /v1/calls`                    | `status` (a call status or `live`)      |
| `GET /v1/messages`                 | `direction` (`inbound` \| `outbound`)   |
| `GET /v1/numbers`                  | `gatewayId`                             |
| `GET /v1/gateways`                 | —                                       |
| `GET /v1/applications`             | —                                       |
| `GET /v1/applications/{id}/routes` | —                                       |
| `GET /v1/recordings`               | `call_uuid`, `from_number`, `to_number` |

`accounts` self endpoints and single-resource `GET`s are not paginated.
