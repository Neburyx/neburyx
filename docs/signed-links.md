# Signed deep links

A deep link is an address of the application that opens one entity. Another system, such as a referral or case tool, can sign the links it makes, so that the person who follows one opens what that system named and nothing else.

A signature says that whoever made a link holds the secret and that the link has not been changed since. It does not say which of the holders that was. **It gives no access.** The person signs in, and the open is checked against their role, their grants and the policy as every open is. A genuine link to a source the person may not read answers as a link to something that does not exist.

A link works until its expiry, for anyone who has it and may read the source, as often as they follow it. There is no way to withdraw one link; changing the secret stops them all.

## Turn it on

Signed links need a sign-in mode (`auth.mode`, see [Set up sign-in](identity.md)).

1. Make a secret of 32 random bytes or more, in base64:

   ```bash
   openssl rand -base64 32
   ```

2. Give it to the application in an environment variable, and to the system that signs the links.
3. Name the variable in the mapping file:

   ```yaml
   links:
     secret_env: NEBURYX_LINK_SECRET
   ```

The application does not start when `links` is set without `auth.mode`, when the block has no `secret_env`, has a key it does not know or has a `require_signature` that is not `true` or `false`, or when the variable is unset or does not hold 32 bytes or more in base64.

## Refuse unsigned links

By default a link with no signature and no expiry still opens, so that the links the application and your people already use keep working. While that is so, anyone can take both the signature and the expiry off a link and change what is left: what the signature protects is the trust in a link that still has one. A link with only one of the two is not valid either way. To accept only signed links:

```yaml
links:
  secret_env: NEBURYX_LINK_SECRET
  require_signature: true
```

A link with no signature then says that it is not valid, whether it is followed or pasted into the application. The demo case and the tour do not use links and keep working, and so does opening an entity by its parts.

## The address

```
/<source>/entity/<entity type>/<stable ID>?caseRef=<case reference>&expires=<seconds>&signature=<signature>
```

- `caseRef` is optional. An empty one is not allowed: leave the parameter out.
- `expires` is the Unix time in seconds at which the link stops working, in decimal digits with no sign and no leading zero.
- `signature` is 43 characters, described below.

The application reads a link only within these bounds, so a signer keeps to them:

| Part | Bound |
|---|---|
| Source | The ID as the mapping file names it: up to 64 characters |
| Entity type | Up to 200 characters |
| Stable ID | Up to 400 UTF-16 code units (400 characters of the Basic Multilingual Plane) |
| Case reference | 1 to 100 characters |
| Expiry | Up to 16 digits |
| Whole address, with the scheme and host | Up to 8192 characters |

Encode the source, the entity type, the stable ID and each parameter value once, as `encodeURIComponent` does. A `+` is a plus sign, not a space. In the path, a value made only of dots and tildes gets a `~` in front (`..` is written `~..`); the signature covers the value itself, without that `~`.

## What is signed

The signature is HMAC-SHA-256, keyed with the bytes the base64 secret stands for, over the UTF-8 text made of `neburyx-link-v1` followed by five fields in this order: source, entity type, stable ID, case reference, expiry. Each field is written as its length **in bytes** in UTF-8, a colon, and the value. A link with no case reference has an empty field, written `0:`. The result is written as base64url without padding.

Values are signed as they are: nothing is trimmed, and Unicode is not normalized. A value of a signed link holds no control character and no half of a surrogate pair.

## Example

The values are made up, and the secret is for this example only.

| | |
|---|---|
| Secret (base64) | `c3ludGhldGljLWV4YW1wbGUtc2VjcmV0LTMyLWJ5dGU=` |
| Source | `claims` |
| Entity type | `Kund:in` |
| Stable ID | `Zoë/42` |
| Case reference | none |
| Expiry | `1893456000` |

The signed text is:

```
neburyx-link-v16:claims7:Kund:in7:Zoë/420:10:1893456000
```

The address is:

```
/claims/entity/Kund%3Ain/Zo%C3%AB%2F42?expires=1893456000&signature=-hj3Lyme3v0j4HWU4FSLPX0xo2CsfkybBnr2O3GbMjk
```

## Make a link on the host

`neburyx link` prints one signed link, to check your setup or to hand a link to a person:

```bash
neburyx link <source> <entity-type> <stable-id> --case-ref <reference> --expires-in <hours>
```

The source and the entity type are the names of the mapping file. `--case-ref` is optional, and `--expires-in` is a whole number of hours from 1 to 8760, 24 when left out. The command prints the whole address on `server.public_url` and nothing else on standard output.

It runs like the other host commands, with `DATABASE_URL`, `NEBURYX_CONFIG` and the variable that holds the secret, against a database that is migrated and on which the application has started once in the same sign-in mode. The application itself need not be running. It reads no source and does not check that the entity exists, and the link gives no access to anyone who does not have it.

## What the application answers

Before anything is read, the application checks the link. An expired link says that it has expired; a link that was changed, copied in part or signed with another secret says that it is not valid. Neither names what the link pointed to. Only a genuine link is ever called expired. A link with no signature and no expiry opens as before, unless `require_signature` is `true`. An address with the shape of a link that cannot be read, such as one with a parameter twice, says that it is not valid where people sign in.

Each check is recorded as one queued audit event, `link.verify`, that holds the outcome and nothing of the link: it is written shortly afterwards and the answer does not wait for it ([Audit events](audit-events.md)).

## Signing in first

A person who is not signed in sees why sign-in appeared and arrives at the link afterwards, where it is checked then, so a link that ran out meanwhile says so. With single sign-on nothing of the link is sent to the server during sign-in: the browser tab keeps the address and the application asks to come back to the start page with a random value. Where the browser refuses or loses that storage, the person arrives at the start page and can follow the link again.

## Keep the secret and the links out of logs

The application logs no request address, and its pages tell the browser to send their address to nobody as a referrer. A reverse proxy in front of it may log addresses, and the address of a signed link holds its signature: **set the proxy to leave the query out of its logs, both of the request address and of the `Referer` header**.
