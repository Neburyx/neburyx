# External lookup

An analyst can ask for one outside check of a value in an investigation. This is off by default: nothing can be sent until the operator names a destination here, and nothing is sent until the analyst confirms the exact payload and the exact destination.

`NEBURYX_LOOKUP_CONFIG` is an absolute path to a YAML file the API can read. Unset (or empty), no destination is offered. A relative path, a missing or unreadable file, or a fault in the file is refused when the API starts, with one line that names the destination (by its `id`, or by its number in the list) and the problem, never a value, and exit code 1. The file is read once, at start; to change it, restart the API.

## With Docker Compose

The shipped `deploy/compose/compose.yaml` does not pass `NEBURYX_LOOKUP_CONFIG` by name, and the `api` container sees only two folders of the host: the mapping folder `config/` (or the folder `NEBURYX_CONFIG_DIR` names), read-only at `/etc/neburyx`, and the `neburyx-exports` volume at `/data/exports`. So save the file under `config/`, for example as `config/lookup.yaml`, and add the line `NEBURYX_LOOKUP_CONFIG=/etc/neburyx/lookup.yaml` to `source.env` next to `compose.yaml` (mode 0600, never committed; the `api` and `migrate` services read it). The path is the one inside the container. Put the variable each destination's `credentialEnv` names in `source.env` too, as `LOOKUP_ONE_KEY=<the key>`. The API runs as the user `node` (uid 1000) in the container, so the file must be readable by that user: on Linux a file that another user made with mode 0600 cannot be read by uid 1000, so give it to that user (`sudo chown 1000 config/lookup.yaml`) or make it readable to others. Then run `docker compose up --wait --force-recreate api` from `deploy/compose` to recreate the application with the new settings.

## The file

```yaml
destinations:
  - id: outside-one            # lowercase letters, digits and hyphens
    label: Outside one         # shown to the analyst, at most 80 characters
    url: https://lookup.example.test/v1/check
    kind: check                # a label the operator chooses
    fields:
      - entityType: node_a     # an entity type of the mapping
        property: name         # a property of that type
        parameter: subject_name
    timeoutMs: 10000           # optional, 1000 to 30000
    maxResultBytes: 16384      # optional, 256 to 65536
    credentialEnv: LOOKUP_ONE_KEY   # optional, the name of a variable; the value is never in the file
    allowPrivateAddress: false # optional, see below
```

Only these keys are allowed, and a repeated key is refused. The file may be at most 64 KiB, with at most 8 destinations and 12 fields each. A YAML alias is refused. A destination's limits may be lower than the ceilings above and never higher.

A `fields` entry names a property of the mapping and the parameter name it is sent under. The parameter name is the operator's own label; it is never a property name read from the data. A property that the mapping marks as masked is left out of the payload when the viewer's mask is on and listed as not sent with one identical reason (`not-available`); the request is refused only when no field is left to send.

## The address policy

- The `url` is https, with no credentials, no query and no fragment.
- The destination's name is resolved when the lookup is sent, the addresses are checked, and the request goes to the checked address, so a name that changes between the check and the send cannot redirect it.
- Public addresses are allowed. Private ranges (10/8, 172.16/12, 192.168/16, fc00::/7) are allowed only when the destination sets `allowPrivateAddress: true`; the API then logs a warning at start naming the destination.
- These are never allowed, whatever the setting: loopback, link-local, the cloud metadata addresses, multicast, reserved, documentation and carrier-grade ranges, and the IPv6 forms that embed an IPv4 address. An IP address written as the host needs `allowPrivateAddress: true` and must be a private one.
- A redirect is not followed.

## What a destination receives

One HTTPS POST to the configured URL. The body is the object of the parameters the analyst confirmed, such as `{"subject_code":"...","subject_name":"..."}`, with keys in order and no spacing; nothing else leaves: not the destination's `kind`, the approval, the entity reference or any identifier. No value is ever in the path or the query. The headers are `Content-Type: application/json`, `Content-Length`, `Host`, `Accept-Encoding: identity`, `Connection: close`, `User-Agent: neburyx-lookup` and, when `credentialEnv` is set, `Authorization: Bearer <value of that variable>`; there is no cookie and no Referer. The variable is read when the request is sent, and a request is never sent without it. Certificates are always verified, no redirect is followed, nothing is retried and no proxy is taken from the environment (an egress proxy is not supported).

The name of the destination is resolved when the request is sent, every address is checked, and the connection goes to one checked address with the name as SNI and `Host`, so an answer that changes between check and connection cannot redirect it. An IP address written as the host has no SNI and its certificate is checked against that IP.

The answer must be JSON (`application/json` or `+json`), at most `maxResultBytes` after any decompression, and one of:

```json
{"status":"found","items":[{"data":{"any":"object"}}]}
{"status":"not-found"}
```

An item holds its `data` object; `origin` and `provenance` are set by Neburyx (the destination's `id` and the time of the answer) and whatever the destination sends for them is dropped. Any other answer ends the lookup without a result, and the destination's own text is never shown, kept or logged. A request that ran past the destination's timeout ends with the outcome `timed-out` (and the timeout that applied), and an answer larger than the limit ends with the outcome `too-large`; neither carries a code. Every other case is an outside lookup that is `unavailable` with one stable code: `credential-missing`, `address-refused`, `resolve-failed`, `connect-failed`, `not-json`, `invalid-answer`, `bad-status` (not a 2xx answer), `destination-unavailable` (the destination said so). One lookup at a time per person per process: a second is refused (`lookup-running`) while the first runs, and a cancel stops the request and is never reported as not found.

The result is shown as outside material. It is never treated as an instruction, never triggers another action and is never read by the assistant as one.

## Who may look up

Where sign-in and roles are on, a lookup takes a value out of the product, so it needs what an export needs: an Administrator or an Investigator. A Viewer is refused `POST /v1/lookup/prepare` and `POST /v1/lookup/send` with `ACCESS_DENIED`, `details.reason` `lookup-not-allowed`, before anything is read or sent, and the refusal is recorded as `lookup.prepare` or `lookup.send` with the result `denied`. `POST /v1/lookup/deny` stays open to every role: it sends nothing, and a person whose role changed can still decline what they prepared. In the web app a Viewer sees **Look up outside…** greyed, with the reason.

## Sending or declining a lookup

`POST /v1/lookup/send` takes the `approvalToken` and the viewer's `mask`. It opens the token, checks that the destination, the investigation, the person's access and every value are as they were approved (otherwise one `CONFLICT` with `lookup-changed`, and nothing is sent), uses the approval up, stores the first record (`lookup.send`), sends the exact payload to the exact destination, stores the second record (`lookup.outcome`) and only then answers. The person's access is read again once the connection to the destination is up, as the last thing before the request is written to it: access that changed since the request began records the send as `cancelled` and answers `lookup-changed`, and nothing is sent. The result of a payload that holds revealed values is given only while the person may still reveal: withdrawn after the request left, the result is withheld with `ACCESS_DENIED`, `details.reason` `lookup-result-withheld` and `details.dispatched` (the three states below), which is what says whether the request left. Its answer holds the outcome (`found`, `not-found`, `unavailable` with a code, `timed-out`, `cancelled` or `too-large`), the destination, the retrieval time, the size and the result as outside text lines. A `timed-out` answer carries the configured timeout exactly as `timeoutMs`, and a `too-large` answer the configured cap exactly as `maxResultBytes`; `timeoutSeconds` (rounded to the nearest second, at least 1) and `maxResultKiB` (rounded up, at least 1) are deprecated, are kept for older readers and always agree with them. Every answer says whether the request was `dispatched`, in three states: `no` (nothing was written to a verified connection to the destination, so nothing left), `unknown` (the connection was made but the request is not confirmed written out, so it may have been acted on) and `yes` (the request was written out). A lookup that fails or is cancelled while `no` (the name does not resolve, the address is refused, the connection does not come up, the wait runs out first) is `unavailable` with a code, or `cancelled` with `dispatched` `no`. `found` and `not-found` come only with `yes`; `timed-out` and `too-large` come only with `unknown` or `yes`. A returned item carries `rows` (the indent, the key and the value apart); its `lines` (the same rows as one text each) are deprecated and always agree with them. `POST /v1/lookup/deny` uses an approval up without sending.

- When the first record cannot be stored nothing is sent: `AUDIT_UNAVAILABLE` with `sent: false`; the approval is used up either way, so the person prepares again, and neither answer is retryable. When the second cannot be stored the result is withheld: `AUDIT_UNAVAILABLE` with `sent: true` and `dispatched` (`no`, `unknown` or `yes`), and a `lookup.unconfirmed` record is queued. The one exception is a send whose access changed before it left: nothing was sent, so the answer is the refusal for that change, and where its `cancelled` record cannot be stored the `lookup.unconfirmed` record is queued all the same. A send is unconfirmed when its `lookup.send` record has no `lookup.outcome` record with the same send identifier after 90 seconds (the destination timeout ceiling, 30, plus the audit write timeout ceiling, 60), or has a `lookup.unconfirmed` one. No route reads the audit log; the pairing is a query on it by send identifier.
- An approval that is forged, altered or another person's gives one `INVALID_REQUEST` (`lookup-approval-invalid`); an expired one `CONFLICT` (`lookup-approval-expired`, with `approvalMinutes`), and so is one made before the person's access on the source changed, or for a source since removed or re-pointed: nothing is read or sent and the approval is used up (a person who no longer holds the source is answered `lookup-changed`, and a failed check of the access sends nothing and leaves the approval); one already used or declined `lookup-approval-used`.
- The result is shown as plain text lines (indent kept to six levels, each value cut at 2000 characters, the cut ones named, control and direction characters removed). No value of the payload or the result is in a log or an audit record.

## Preparing a lookup

`POST /v1/lookup/prepare` takes the investigation, the destination and the entity (`ref`, as the API returned it) and the viewer's `mask`. It reads the entity through the gate as that person may see it, builds the payload from the destination's fields for that entity type and answers exactly what would be sent where: the destination, the entity's label, the parameter names and values, the fields not sent, an `approvalToken`, its `approvalId` and `approvalMinutes` (15). No request leaves the product, and the answer is never cached.

- A field that is masked, partly masked (it starts with the mask character), unreadable or empty is not sent, and one identical reason (`not-available`) covers all of them. When no field can be sent the request is refused (`lookup-nothing-to-send`); when the destination has no fields for the entity type it is refused (`lookup-entity-not-taken`).
- An entity the person may not read, one that does not exist and an investigation that is not theirs give one identical `NOT_FOUND`. A closed or archived investigation, or one whose source changed, says so (`CONFLICT`).
- Another lookup of the same person running in this process is refused with `lookup-running`.
- The approval holds no value. The signed token holds the entity reference, the destination, the SHA-256 of the exact bytes of the payload and the SHA-256 of the destination's configuration entry, with the version of the person's access on the source and which source its id named; the row in the application database (`lookup_approvals`) holds only its identifier, the person, the investigation, the source, its state and its expiry. It is signed under a label of its own, is single-use, expires after 15 minutes, works on any copy of the API and after a restart, and at most five are outstanding per person: a sixth uses up the oldest. Changing a destination's entry (its URL, fields, credential name, limits or address flag) and restarting invalidates every open approval of it.
- Values appear only in the response to the person who asked. No log, error, audit record or approval holds one.

## Audit and the list

The audit record holds metadata only (the destination, the field names, the payload hash, sizes and the outcome), never a value. `GET /v1/lookup/destinations?sourceId=…` returns the destinations the operator authorized, with the fields of the types the person sees on that source (a destination with none left is not listed). Each has its label, host, kind, whether the address is on an internal network, the entity types, the parameter names, and the parameter names of each entity type (`fieldsByType`, in the destination's order; an entity type the destination takes no field for has no entry). It never returns a URL path, a credential or a value.

## Other vendors

A destination for a particular service is a thin adapter that speaks this wire format; it is not built into the API.
