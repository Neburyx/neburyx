# Set up sign-in

By default Neburyx has no sign-in: everyone who reaches it acts as one local user. This guide turns on **user-based sign-in** on a fresh install: Neburyx keeps the accounts itself, and each person signs in with a password and a code from an authenticator app. With [single sign-on](#single-sign-on) (`auth.mode: sso`) people sign in at your organization's identity provider instead.

Sign-in is part of the published image from 0.2.0 on ([the install guide](install.md#install-without-cloning-the-repository) names the tag). Its code is in `ee/auth`, built into the same one image as the rest of Neburyx and under the same Apache-2.0 licence; there is no licence key or edition switch. The application loads it where `auth.mode` is set in the mapping file, and only there.

## Before you start

- **This is for isolated testing.** A person reads a source only if they hold a grant for it, and until you give grants nobody reads anything: see [Give people access to sources](grants.md). Every signed-in person sees the properties the mapping marks `pii` masked; an Administrator, on a source they are granted, or an Investigator with the [sensitive-properties grant](grants.md#the-sensitive-properties-grant) on it can turn masking off, and each time they do is recorded ([masking](technical-architecture.md#masking); [what the record lists](audit-events.md)). A role hides nothing else inside a source unless a `hidden_types` rule of the mapping file names entity types or relationship types to hide from it ([restricted types](technical-architecture.md#restricted-types)), so give a source only to people who may see all that their role is shown of it, and do not rely on sign-in to protect a graph of real people.
- **You need** Docker Engine 28 or later with Docker Compose 2.24 or later (`docker version`, `docker compose version`), and `openssl` (1.1.1 or later, for `req -addext`, if you make your own certificate authority). With an older Docker Engine, other machines on the same network segment can reach a port published on `127.0.0.1`.
- **Use a fresh application database.** The mode is fixed at the first start: it is stored in the database, and a server whose mapping names another mode does not start. An install that has already started without sign-in stays without it. Do not point sign-in at a database that holds work you need to keep.
- **Follow [Install](install.md#install-without-cloning-the-repository) up to and including [the step that writes `.env`](install.md#step-2-write-the-settings-file)**, and do not start the stack yet: steps 1 and 2 make `config/neburyx.yaml` and `.env`, which this guide then adds to. This guide needs no file beyond the ones those steps make; it writes the others itself. The order is: Install's mapping and `.env`, then [the key](#make-the-authenticator-key), then the [sign-in blocks](#choose-how-people-reach-it) of your arrangement, and only then [the first start](#start-and-invite-the-first-administrator). Every command here runs in the Compose folder (`neburyx-install` if you installed without cloning, `deploy/compose` in a clone).
- **Run one API process.** Sign-ins in progress and request counts are held in its memory.
- **Read [Limitations](#limitations)** at the end of this guide before you rely on sign-in.

## Make the authenticator key

This is for user-based sign-in. [Single sign-on](#single-sign-on) needs it only if you keep a [break-glass account](#break-glass-account). Neburyx encrypts each account's authenticator secret with a key that you give it. Make one, once:

<!-- identity:key -->
```bash
( umask 077
touch source.env && chmod 600 source.env || exit 1
if grep -q '^NEBURYX_TOTP_KEY=' source.env; then
  echo "NEBURYX_TOTP_KEY is already set; not changed"
else
  key=$(openssl rand -base64 32) && [ ${#key} -eq 44 ] || { echo "no key was written" >&2; exit 1; }
  printf '\nNEBURYX_TOTP_KEY=%s\n' "$key" >> source.env
fi )
```

`source.env` is the file that holds your secrets: git and the image build leave it out, and the `api` and `migrate` services read it. The key is never written in `neburyx.yaml`; the mapping only names the variable that holds it. `docker compose config` prints the values of this file, so do not share that output. When you [add a source's login](install.md#the-source-login), add to this file and do not replace it.

Keep a copy of the key with your other secrets.

### If the key is lost or changed

This section is for user-based sign-in; for the break-glass account's key, see [Before you make it](#before-you-make-it). There is no key rotation. With another key the application still starts, but no stored authenticator can be read, so nobody who already has an account can sign in. The sign-in page shows only its generic failure. A right password and code that are refused for this reason count toward no lock and not toward the break-glass alert, so retrying locks nobody (the limits on attempts still count each try); each one writes the warning `identity.authenticator_key_mismatch` with the account's ID to the log, and that line points at the key. For a person's account, `recovery-link --reset authenticator` makes a working authenticator; for the break-glass account, run `create --replace` with the key the server has. The refusal of `recovery-link --reset password` ("the key in the variable auth.totp_key_env names does not open this account's authenticator") tells you the key is wrong, but run it only for a person you are about to recover: where the key is right it issues a real link, which ends that person's sign-ins, replaces any earlier recovery link and clears a lock.

If you have the original key, put it back in `source.env` and recreate the application with the command below. Nothing else is needed, except for anyone who set up an authenticator while another key was in place: replace or recover their account, as below. If you do not have it, remove the `NEBURYX_TOTP_KEY` line from `source.env`, run the command above to make a new key, and recreate the application the same way:

<!-- identity:restart -->
```bash
docker compose up --wait --force-recreate api
```

Recreating the application drops sign-ins that are in progress.

**With a new key**, each account needs a new authenticator. A [recovery link](#replace-a-lost-password-or-authenticator) is made for that and keeps the account and what it saved. Issuing one signs the person out, so issue it when the person can use it. The command is this one, with `--reset authenticator`; `--reset password` is no use here: the new key cannot open the account's old authenticator, so the command refuses with exit code 1 and names `--reset authenticator`, and a password link made before the change shows the page's expired state ("This link has expired or was already used."):

<!-- identity:recover-authenticator -->
```bash
docker compose run --rm --no-deps api admin recovery-link --reset authenticator jordan.example
```

The person needs their password as well. If someone has lost that too, replace their account with a new one:

1. Issue an [invite](#issue-an-invite) for a new Administrator under a sign-in name that is not in use. Have that person join before you go on: the last active Administrator cannot be disabled, and a second active Administrator ends that rule. Signing in as them is a good check that their authenticator works.
2. For each old account you replace, run the [disable command](#disable-or-let-a-person-back-in) with its sign-in name, then invite the same name again with the role the person should have, and have the person join again. What the person saved stays with the old account.

Changing the key ends nothing: a person who is already signed in stays signed in until the sign-in ends by itself, the account is disabled, or a recovery link is issued or used for it. While a sign-in is alive in a browser, `/signin` takes it on to the application, so to test the new key sign out first.

## Choose how people reach it

Sign-in sends a password, so Neburyx accepts it in two arrangements only. In both, the application's own port stays published on `127.0.0.1`.

| Arrangement | Who it is for | What it protects |
|---|---|---|
| **Loopback** | Trying it on one machine | Nothing on the network is exposed: the port is published on `127.0.0.1` only. There is no TLS, so every program on the machine is trusted. |
| **TLS at a reverse proxy** | People on other machines, for an isolated test deployment | The browser's connection to the proxy is encrypted and the browser checks the certificate. The proxy reaches the application over a network inside Docker. |

### Loopback: add the sign-in settings

Add these two blocks to `config/neburyx.yaml`, at the top level, beside `sources`:

<!-- identity:mapping-loopback -->
```yaml
auth:
  mode: user_based
  organization: Example Organization
  totp_key_env: NEBURYX_TOTP_KEY
server:
  public_url: "http://localhost:8080"
```

`organization` is the name the sign-in pages show; leave it out to show none. `public_url` is the address browsers use. Open `http://localhost:8080` under exactly that host name: `http://127.0.0.1:8080` is refused. If you set `NEBURYX_PORT`, use that port here. Then [start and invite](#start-and-invite-the-first-administrator).

### TLS at a reverse proxy

This example runs nginx beside the application and gives it a certificate from a certificate authority you make yourself. It uses `neburyx.example.test`; replace it with your host name everywhere it appears. The name must resolve to this machine for the people who use it (to try it on one computer, add the line `127.0.0.1 neburyx.example.test` to its hosts file, or give `curl` `--resolve neburyx.example.test:443:127.0.0.1`). To switch a running loopback install to this arrangement, only the mapping file and the Compose settings change; the database and the accounts stay.

**1. Make the folder for the proxy's files.**

<!-- identity:tls-folder -->
```bash
( umask 077; mkdir -p tls )
```

**2. Put a server certificate in it.** Use one of two ways.

*Your organization issues certificates:* put the server certificate, followed by its intermediate certificates, in `tls/server.pem`, and its key in `tls/server.key` with mode `0600`. Browsers that already trust your organization's authority need nothing more. Skip to the next step.

*You make your own authority:*

<!-- identity:certificates -->
```bash
( set -eu; umask 077
for file in tls/ca.pem tls/ca.key tls/server.pem tls/server.key; do [ ! -e "$file" ] || { echo "$file exists; nothing replaced" >&2; exit 1; }; done
openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj "/CN=Neburyx local authority" -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" -keyout tls/ca.key -out tls/ca.pem
openssl req -newkey rsa:3072 -nodes -subj "/CN=neburyx.example.test" -keyout tls/server.key -out tls/server.csr
printf 'subjectAltName=DNS:neburyx.example.test\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' > tls/server.ext
openssl x509 -req -in tls/server.csr -CA tls/ca.pem -CAkey tls/ca.key -CAcreateserial -days 365 -extfile tls/server.ext -out tls/server.pem
)
```

It replaces nothing, and `openssl` prints rows of progress dots, which is expected. If it stops part-way, delete the `ca.*` and `server.*` files it made in `tls/` and run it again.

Each browser that opens the application must then trust `tls/ca.pem`: import it as a trusted certificate authority (on macOS, open the file in Keychain Access and set it to Always Trust; other systems and browsers have their own import). A freshly made authority is trusted by no browser until it is added to the computer's trust store, and until then a browser may refuse the page outright, with no warning page to click past. Do not tell people to click through a certificate warning. `tls/ca.key` can sign a certificate for any name that those browsers will accept, so move it off this machine, or delete it and make a new authority next time. Both certificates expire after 365 days.

**3. Configure the proxy.** Save this as `tls/nginx.conf`:

<!-- identity:nginx -->
```nginx
server {
    listen 443 ssl;
    server_name neburyx.example.test;

    ssl_certificate /etc/nginx/tls/server.pem;
    ssl_certificate_key /etc/nginx/tls/server.key;
    ssl_protocols TLSv1.2 TLSv1.3;

    # room for the largest request, an evidence capture
    client_max_body_size 13m;
    # Docker's name server, so that a re-created api container is found again
    resolver 127.0.0.11 valid=10s;

    location / {
        set $api http://api:8080;
        proxy_pass $api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

The application believes `X-Forwarded-Proto` and `X-Forwarded-For` only from a proxy you list, and the proxy must overwrite what a client sent, as above.

**4. Add the proxy to the stack.** Save this as `compose.tls.yaml`, next to `compose.yaml`, which you do not change:

<!-- identity:compose-tls -->
```yaml
services:
  api:
    networks: [default, edge]
  proxy:
    image: nginx:1.30.9
    restart: unless-stopped
    depends_on:
      api:
        condition: service_healthy
    ports:
      - "${NEBURYX_TLS_PORT:-443}:443"
    volumes:
      - ./tls/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ./tls/server.pem:/etc/nginx/tls/server.pem:ro
      - ./tls/server.key:/etc/nginx/tls/server.key:ro
    networks:
      edge:
        ipv4_address: 172.31.250.10

networks:
  edge:
    ipam:
      config:
        - subnet: 172.31.250.0/24
```

The proxy has a fixed address so that the application can be told to trust it, and nothing else. If Docker says the subnet overlaps another network, choose another one and change the proxy's address here and in `server.trusted_proxies` in the last step, keeping it a single address (`/32`). Keep nginx on a current release: use the newest 1.30 release rather than an older one. Unlike the application's own port, the proxy's port is published on every address of this machine. If port 443 is taken, or your Docker cannot publish ports below 1024, set `NEBURYX_TLS_PORT` in `.env` to another port and put that port in `server.public_url`.

**5. Tell Compose to use both files**, so that every later command does too:

<!-- identity:compose-file -->
```bash
grep -q '^COMPOSE_FILE=' .env && echo "COMPOSE_FILE is already set; add compose.tls.yaml to it" || printf '\nCOMPOSE_FILE=compose.yaml:compose.tls.yaml\n' >> .env
```

A `COMPOSE_FILE` variable set in your shell wins over the one in `.env`: unset it. Then check that the proxy is selected; this lists service names only:

<!-- identity:services -->
```bash
docker compose config --services
```

It must list `proxy` with the others. The list also holds names such as `NEBURYX_DB_ADMIN_PASSWORD-letters-and-digits-only`: they belong to the Compose files' own checks of the passwords in `.env`, and are expected.

**6. Add the sign-in settings** to `config/neburyx.yaml`, at the top level, beside `sources`. If you made the loopback blocks first, delete them and put these in their place: two `auth` or two `server` keys are refused.

<!-- identity:mapping-tls -->
```yaml
auth:
  mode: user_based
  organization: Example Organization
  totp_key_env: NEBURYX_TOTP_KEY
server:
  public_url: "https://neburyx.example.test"
  trusted_proxies: ["172.31.250.10/32"]
```

`public_url` is the address browsers use, with the port if it is not 443.

To check the proxy before anyone signs in, run `curl --resolve neburyx.example.test:443:127.0.0.1 --cacert tls/ca.pem https://neburyx.example.test/readyz` after the start below; it answers 200. Signing in over `https` can be shown only in a browser that trusts `tls/ca.pem`, because a `curl` call to a sign-in route is refused by design.

## Start and invite the first Administrator

Start the stack:

<!-- identity:start -->
```bash
docker compose up --wait
```

If the stack already runs (an earlier loopback install, say), use `docker compose up --wait --force-recreate api` so the changed mapping is read.

### Issue an invite

Issue the first invite on this machine:

<!-- identity:invite -->
```bash
docker compose run --rm --no-deps api admin invite --role administrator --name "Jordan Example" jordan.example
```

It prints a link to `public_url` that works **once, for 24 hours, for whoever holds it**. Send it to the person on a channel you trust, and give them their sign-in name separately. A sign-in name is 3 to 64 of the letters `a` to `z`, digits and `. _ @ -`; capitals are accepted and stored as small letters. `--name` is the name shown in the application, and `--email` records an address. `--role` is `administrator`, `investigator` or `viewer`; use the same command for every later person.

A link that nobody uses stops working after 24 hours, and until then the sign-in name stays taken. To stop one sooner, or to shut out the account someone made with a link that was seen, [disable](#disable-or-let-a-person-back-in) the sign-in name.

`disable` acts on whatever holds the name **now**: the active account with it, or else the open invite. That may not be what your link made, for example where someone has since invited the name again or let an older account back in. The answer says what was stopped, and it can be put right: a revoked invite is replaced by inviting again, and a disabled account is let back in by its ID, though its sign-ins do not come back.

- `invite … is revoked`: the invite that was still open for the name is revoked, so its link no longer works. Before you invite again, confirm with whoever issued it who it was for and with which role.
- `account … is disabled`: the account that holds the name now is disabled. Before you [let anyone back in](#disable-or-let-a-person-back-in), confirm that the person controls this very account, not only that they once joined: `enable --id`, with the ID the answer shows, brings back the password and authenticator already on it. A newer invite or another active account with the name blocks this, even by ID. Otherwise leave it disabled and invite again.
- A refusal because it is the last active Administrator: the account stays active. [Invite a replacement](#replace-an-account-or-change-its-role) under another name, and until you have disabled this account let only people you trust reach the application.

## Join and sign in

1. Open the link. The page says **Join** and your organization's name, or **Join Neburyx** where none is set, and the role you were invited with.
2. Set a password: at least 12 characters and at most 128, and not one of the common passwords the image ships with. A phrase works well. Type it again under **Repeat password**.
3. Set up your authenticator: scan the QR code with an authenticator app, or type the key into it. The key is shown in groups of four letters and digits (base32); an app takes it with or without the spaces, and a program of your own that makes the codes needs it without them.
4. Enter the six-digit code the app shows, and choose **Finish**.
5. Choose **Sign in**, then give your sign-in name and password, and on the next step a code. A code is accepted once, so if the app still shows the one you used to finish, wait for the next, which takes up to 30 seconds. Unless you have [given the person a grant](grants.md) already, the page you reach is headed **Signed in · no source access** and offers **Sign out** only; give the grant and reload. Your role then shows under your name at the bottom of the sidebar.

A sign-in ends after 30 minutes without activity, and after 12 hours in any case. **Sign out** is in the menu that opens from your name. If your last changes to an investigation could not be saved, the first **Sign out** ends nothing and the investigation says what was not saved. Choosing it again drops those changes, even if the sign-out then fails.

## Change your own password

Open the menu from your name and choose **Account**. Give your current password, a code from your authenticator that you have not used yet and the new password twice. The new password follows the same rules as when you joined.

The change ends every other sign-in of yours, on other devices and in other browsers. The one you used stays signed in, and that sign-in ends no later than the one it replaced would have. A [recovery link](#replace-a-lost-password-or-authenticator) of the account that nobody has used stops working. A wrong current password or code counts toward a lock, and a locked account is told "Too many attempts. Try again later." An account that signs in with single sign-on has no password here and no **Account** item.

## Lockout, limits and sessions

| What | Default | Setting |
|---|---|---|
| Failed attempts that lock an account | 10 | `auth.lockout.attempts` |
| How long a lock lasts | 15 minutes | `auth.lockout.minutes` |
| Password attempts in 60 seconds, for one sign-in name | 5 | `auth.sign_in_limits.per_name` |
| Password attempts in 60 seconds, from one client address | 5 | `auth.sign_in_limits.per_address` |
| Password attempts in 60 seconds, altogether | 300 | `auth.sign_in_limits.total` |
| Idle time that ends a sign-in | 30 minutes | `auth.session.idle_minutes` |
| Longest a sign-in lasts | 12 hours | `auth.session.absolute_hours` |

The ranges are in [the mapping guide](mapping-guide.md#the-auth-section), and [configuration](configuration.md#failed-and-repeated-sign-ins) says how attempts are counted. A wrong password counts toward a lock, and so does a wrong code after a right password. A locked account is told nothing different from a wrong password or code at sign-in; the lock is logged and ends by itself. The one place that says more is the password change under **Account**, which shows "That code is not correct. Enter the newest code from your authenticator." for an ordinary wrong code and "Too many attempts. Try again later." once wrong codes have locked the account, on the next try after the lock begins (the log has `identity.account_locked` when it begins). A limit on one name or address shows "Too many attempts. Try again in a minute."; the overall limit shows "Sign-in is unavailable right now. Try again shortly." An IPv6 client is counted by its /64 network. Behind a proxy, `trusted_proxies` is what lets each client be counted apart; if the proxy sees every client as one address, the per-address limit counts them together.

A change to the mapping file applies after `docker compose restart api`. Then check `docker compose ps` and `docker compose logs api`: a value that is not allowed (`auth.lockout.minutes: 0`, say) stops the application in a restart loop, and the reason is named only in the log. A person who was between the two steps of a sign-in when the application restarted sees the same "Sign-in failed. Check your details and try again." as for a wrong code, and starts again at the password. A sign-in that already exists still ends at the time `absolute_hours` gave it when it began; a changed idle time applies to it the next time its use renews it.

## If something is refused

| What you see | Check |
|---|---|
| The `api` service does not start and names `auth.totp_key_env` | `NEBURYX_TOTP_KEY` is set in `source.env` and is 32 bytes in base64, as the command above makes it. |
| The `api` service stops with "this database was set up with identity mode … and the configuration names …" | The database was started before with another mode. Sign-in needs a fresh application database. |
| The sign-in page loads but says "Sign-in is unavailable right now. Try again shortly." and **Try again** does not help, over `http` | Open the address in `public_url` under exactly that host name and port; `http://127.0.0.1:8080` is refused when `public_url` says `localhost`. |
| The same over `https` | The proxy's address is in `server.trusted_proxies`, the proxy sends `X-Forwarded-Proto: https`, and `public_url` is the address in the browser's bar. |
| A script or `curl` call to a sign-in route is refused with 403 | By design: the sign-in routes accept only the application's own page in a browser, which sends the `Origin` of `public_url`, a cookie and a proof header that the page itself requests and returns. A plain HTTP client is not a supported way to sign in, and the page of the sign-in does not set the cookie for it. Sign in with a browser. |

## Manage accounts

Accounts are managed from the host, from the Compose folder with the stack up. In user-based mode an Administrator also invites, changes roles, [disables and enables](#disable-or-let-a-person-back-in) accounts and issues [recovery links](#replace-a-lost-password-or-authenticator) on the Users page; a person changes [their own password](#change-your-own-password) or recovers their own account. If a sign-in name starts with `-`, write `--` before it in these commands.

With [single sign-on](#single-sign-on), people and roles are managed at the provider. Of the commands here only `disable` and `enable` apply, naming the account with `--id <account id>` or `--email <address>`; `invite` and `recovery-link` are refused. `--email` matches the address the provider gave at the person's last sign-in, so use `--id` where an address is missing, has changed or has passed to someone else. For example, `docker compose run --rm --no-deps api admin disable --email ada.example@example.test`, and `enable` the same way; the answer names the account's ID, which `--id` takes in later commands. The last active Administrator cannot be disabled here either, and that count includes the [break-glass account](#break-glass-account). Neither `disable` nor `enable` acts on that account, and a recovery link does not recover it.

**Add a person** with the [invite command](#issue-an-invite), giving the role in `--role`.

### Teams

In user-based mode an Administrator keeps teams on the **Teams** tab of the **Users and access** page: **New team**, **Rename** and **Delete** on a row, and **Members**, which lists the people in a team, removes one and adds an active account found by name, sign-in name or address. Each is saved when its button is pressed and is recorded in the audit log. A team is only a group of people and gives no access. A disabled account stays in its teams, is counted and can be removed, but cannot be added. Audit events name a team by its ID, so the name of a deleted team cannot be recovered from the log. With single sign-on the teams come from the provider's groups and are read-only ([Roles and teams](#roles-and-teams)).

### Disable, or let a person back in

In user-based mode an Administrator does this on the Users page: each local account's menu has **Disable** or **Enable**, and either asks first. Disabling there ends what the command below ends, and both are in the audit log under that Administrator. The same holds there as for the command: the last active local Administrator stays active, and an account is not enabled while another active account or an open invite holds its sign-in name. An Administrator who disables their own account is signed out.

From the host, to shut a person out, run this with their sign-in name:

<!-- identity:disable -->
```bash
docker compose run --rm --no-deps api admin disable jordan.example
```

It ends every sign-in of theirs and revokes an open invite of the name, any recovery link of the account, and every open invite and recovery link that they issued themselves, so those people need a new one. What they saved is kept. Run `disable` once: when it revoked an open invite, a second `disable` finds nothing active, and a later `enable` of the name can bring back an older disabled account that held it, so use `--id` for the account you mean. To let them back in:

<!-- identity:enable -->
```bash
docker compose run --rm --no-deps api admin enable jordan.example
```

They get the same account back, with its password and authenticator, and sign in again; an account that is locked stays locked until the lock ends. Enabling is refused while another active account or an open invite holds the sign-in name. Where a name has been used more than once, `enable` with the name means the active account that has it, and where none has and several disabled accounts do, it lists their IDs and changes nothing. Name the account you mean with `--id <account id>`, such as the ID that `disable` printed. The last active Administrator cannot be disabled; in user-based mode only local accounts count, so an emergency account or one left over from single sign-on does not stand in. [Disable and enable an account](configuration.md#disable-and-enable-an-account) lists how an account is named and what the two commands refuse.

### Replace a lost password or authenticator

A recovery link is for a person with an active account who has lost one of the two and still has the other: it replaces what was lost and keeps the account. To get back in, the person opens the link and follows the page. For a forgotten password they give a code of their authenticator that they have not used yet (the code of the window they last signed in with is refused, so they wait up to 30 seconds) and the new password twice. For a lost authenticator they give their password, add the key the page shows to an authenticator app and enter a code from the new entry. Using the link ends every sign-in of theirs and signs nobody in: they sign in afterwards as usual, with a new code, since the one the page took is used up.

Issuing a link changes things at once, even if nobody ever uses it: it signs the person out everywhere, lifts a lockout and ends an earlier recovery link of the account. The password and authenticator stay as they are until the link is used. In user-based mode an Administrator issues it for another active account from the account's menu on the Users page; nobody can issue their own there. The page shows the link once. From the host, which also works when no Administrator can sign in, the command for a forgotten password is:

<!-- identity:recover-password -->
```bash
docker compose run --rm --no-deps api admin recovery-link --reset password jordan.example
```

For a lost authenticator, use `--reset authenticator`. The command prints a link that works once, for 72 hours. Using it takes the factor the person still has: a forgotten password is replaced with a code of the authenticator, and a lost authenticator with the password. The link alone is therefore not enough; still send it on a channel you trust. The command is refused when no active account has the sign-in name. A recovery link issued by an Administrator on the Users page stops working if that Administrator is disabled or loses the role, and the person needs a new one.

### Replace an account, or change its role

An Administrator changes a local account's role on the Users page. The person is signed out; the account, its password, its authenticator and what it saved stay, and the change is in the audit log. Where the role taken away is Administrator, the invites and recovery links that person issued and that are still open are revoked with it, and the dialog says how many there are. The last active local Administrator keeps the role. There is no command that changes a role.

To give a new password and authenticator to a person who has lost both:

1. Disable the account.
2. [Invite](#issue-an-invite) the same sign-in name, with the role the person should have.
3. The person joins again, with a new password and authenticator.

This makes a new account. The person's private work stays with the old, disabled account, and the new one does not see it until an Administrator [moves their investigations](#move-a-disabled-accounts-investigations); a saved pattern that was shared stays available as before.

If the person is the only active Administrator, the first step is refused. Invite a replacement Administrator under another sign-in name, have that person join, and then disable the old account. Signing in as them first checks that their authenticator works.

### Move a disabled account's investigations

In user-based mode an Administrator can give the investigations of a disabled local account to another person, so that the work of someone who left is not stranded. On the Users page, the menu of a disabled account has **Transfer investigations…**, which asks who receives them. Behind it the request is `POST /v1/admin/users/{id}/transfer-investigations`, where `{id}` is the disabled account and the body names the person who receives the work (`toUserId`) and the account's version as the directory of users lists it (`expectedVersion`). The receiver is an active local account whose role can save investigations; an Administrator may name themself. Disable the account first: an active account is refused.

Every investigation the account owns moves in one step, open, closed, archived and deleted ones still within their purge period, each with its draft, saved views, notes and AI notes. Nothing is granted: the receiver sees an investigation only with access to its source, under their own hidden types and masking, and the answer says nothing of how many there were or on which sources. Titles and notes are text a person typed and are carried as typed, so they can hold a value that the receiver would see masked in the graph. Exports, evidence packs, saved patterns, lookup approvals, assistant chats and agent runs stay with the account that made them. An export of a moved investigation can no longer be downloaded by the account that made it: it is refused as a change of access. The move cannot be undone by enabling the account again; to give the work back, disable the person who received it and move it from them, which moves their own investigations too.

The audit log records one event for the transfer and one for each investigation, and the move is made only when all of them are stored. The events must be stored within `NEBURYX_AUDIT_WRITE_TIMEOUT_MS` (5 seconds by default). On a developer machine 240,000 investigations moved within the default limits, in about 11 seconds for the whole request; a slower or busier database holds fewer. That is the largest number tried, not a limit: nothing larger was measured. Where they do not fit, the answer is `AUDIT_UNAVAILABLE`, nothing is moved and the request can be sent again. The person who runs the installation can raise `NEBURYX_AUDIT_WRITE_TIMEOUT_MS` (see [the audit settings](audit-events.md#settings)) and restart; values above 10 seconds do not help, because one statement of the database is stopped at 10 seconds. Where the answer to a transfer is lost, the Audit log shows whether it was made: a `user.investigations.transfer` event for the disabled account.

## Hide types from a role

A [grant](grants.md) gives a person a source; a `hidden_types` rule of the mapping file takes types of it away from a role. To add, change or take back a rule, edit the file, then run in the Compose folder:

1. `docker compose run --rm --no-deps api type-rules` shows what the file hides and whether it is recorded.
2. `docker compose run --rm --no-deps api type-rules record` records it. It runs in a one-off container, so no API needs to run. A read or an answer already past its check when it returns still goes through.
3. `docker compose up --wait --force-recreate api` restarts with the new file.

A first install with a rule migrates (`docker compose run --rm migrate`), records, then starts. If you forget to record, the API does not start with the new file and says why; if you forget to restart, the running API serves nothing from a source whose rules changed. [Hide types from a role](grants.md#hide-types-from-a-role) has the steps in full and what a rule does not do.

## Single sign-on

With `auth.mode: sso` people sign in at an OpenID Connect provider and get a role from the provider's groups. The sign-in page has one button, **Continue with single sign-on**, which sends the browser to the provider and brings it back to the page of the application the person asked for, or to the start page; text typed into a filter and anything after `#` are not kept. A person whose groups give no role is signed in and sees a page marked "Access denied" and headed **Signed in · no role**: who they are, a line telling them to contact their organization administrator, **Sign out**, and nothing else. A person with a role who can read no source in the mapping file sees the same page headed **Signed in · no source access**; after a [grant](grants.md), a reload shows the application. A sign-in that does not complete says so, usually with a support reference to give an administrator. It needs no authenticator key, except for the [break-glass account](#break-glass-account), which you can keep for when the provider is down. Turn it on for an installation with a fresh application database. The mapping blocks above are for user-based sign-in: take from them only the `server` lines of your [arrangement](#choose-how-people-reach-it).

### Register at the provider

Settle the host and port people will open first, since the addresses you register are built from them: a TLS proxy on a port other than 443 changes `server.public_url`. At the provider, register a client for the authorization code flow with a client secret. Neburyx always sends a PKCE challenge (`S256`); where the provider has a switch that requires PKCE, as Keycloak's **Require PKCE** is, it may stay off, as it is by default, or be set to `S256`. Neburyx sends the secret as `client_secret_basic` when the provider's metadata lists that method or omits `token_endpoint_auth_methods_supported`, and as `client_secret_post` when that is the only one of the two it lists; a list with neither is refused. The redirect address is the origin of `server.public_url` followed by `/v1/auth/oidc/callback`: the scheme, the host name in small letters, and the port only where it is not the default, as in `https://neburyx.example.test/v1/auth/oidc/callback`. The provider returns to it with a `GET`, the result in the query.

The provider must also put each person's groups in the ID token, as a list of names (a single name may be plain text) in the claim `groups`, or in the claim that `auth.sso.groups_claim` names. Groups are read from nowhere else. Some providers release them only for a further scope, which `auth.sso.scopes` asks for.

### Example: Keycloak

Keycloak is one example of a provider; nothing in Neburyx is specific to it, and any provider that does what the section above asks works the same way. This example assumes a Keycloak realm that is already running over `https` (for a trial on one machine, a Keycloak started in its development mode over `http` on a loopback address works too), reachable from the application's container and from people's browsers (see [Add the settings](#add-the-settings) for the address rules). Neburyx's own test used Keycloak 26.8.2 with a realm set up as follows; make these settings in the realm you use, and check their names against your version:

- **The client** is an OpenID Connect client with client authentication on and the standard authorization code flow (**Standard flow**) only: direct access grants and every other flow off (recent Keycloak versions leave direct access grants off already; the Credentials tab may also show an **Allowed authentication method** field, which you leave as it is). Under its credentials, use the client authenticator **Client Id and Secret** (the name varies a little between versions); Neburyx authenticates to the token endpoint with HTTP Basic where Keycloak advertises it, so do not restrict the client to the POST body. The client's ID is `auth.sso.client_id`, and its generated secret (a long string; the Credentials tab has a copy button) goes in `source.env` under the name that `auth.sso.client_secret_env` gives. In **Valid redirect URIs** put the one callback address of [the section above](#register-at-the-provider), and in **Valid post logout redirect URIs** the sign-out return address, the origin of `server.public_url` followed by `/signin`.
- **The scopes** `profile` and `email` stay linked to the client, as they are by default: Neburyx asks for them and for `openid`, which Keycloak needs no scope for, and Keycloak refuses a request for a scope the client lacks. The groups need no scope of their own.
- **The groups** come from a mapper of the type **Group Membership** added to the client's dedicated scope, with a name of your choice (the form requires one; `groups` will do), the token claim name `groups` (a simple top-level name; if you use another in `auth.sso.groups_claim`, give it no dot, since Keycloak turns a dotted name into a nested object, which Neburyx does not read), **full group path off**, **Add to ID token** on, and **Add to access token**, **Add to lightweight access token**, **Add to userinfo** and **Add to token introspection** off (Keycloak 26.8.2 starts with full group path, ID token, access token, userinfo and token introspection on, and lightweight access token off). With the full path off the claim holds the group's own name only, so every group you list under `roles` needs a name that no other group of the realm has, nested ones included: two groups of one name, a top-level one and a nested one for instance, would both give the same role. With the full path on, the names read `/neburyx-investigators`; that works too if `roles` lists exactly those paths.
- **The issuer** is the address Keycloak gives as `issuer` at the realm's address followed by `/.well-known/openid-configuration` (`https://<keycloak host>/realms/<realm name>/.well-known/openid-configuration`, with the port and any path prefix your Keycloak is served under), copied exactly. Use it as `auth.sso.issuer`.
- **The people** sign in with the realm's own prompts. In the test realm every person is enabled, has a password with **Temporary** off (it is on by default; after you save, Keycloak asks you to confirm "Set password?"), **Email verified** on (it is off by default), a verified email address, a first name and a last name, because a person whom Keycloak stops with a required action, such as completing a profile or changing a password, only returns once they have completed it (Keycloak shows a page such as **Update Account Information** and the sign-in does not complete until it is done); if the sign-in then takes longer than 10 minutes, start again. Neburyx identifies a person by the issuer and Keycloak's subject, and needs no email address.

What the automated test did: it started Keycloak over `http` on the same machine with the realm read from a file, signed people in by the server's own endpoints, and checked that each person has the role and teams of their groups and that a person in no listed group has no role. It also ended a sign-in at Neburyx and then at Keycloak, confirming where Keycloak asked, and checked that Keycloak sent the browser back to `/signin`. A separate run followed these steps in Keycloak 26.8.2's own administration pages and signed in people of each role, a person in none of the listed groups (**Signed in · no role**), and a person Keycloak stopped with a required action; it chose **Sign out** in the application, confirmed at Keycloak, returned to the sign-in page and was asked for a name and password again. When you try it, use two browser sessions: a person in a mapped group, who should reach the application with that role (or **Signed in · no source access** until you give them a [grant](grants.md) and reload), and a person in none, who should see **Signed in · no role**. Then choose **Sign out**, complete any confirmation Keycloak asks for, and check that you return to the sign-in page. Returning there does not show that Keycloak ended its own session, since Neburyx goes to the same page when it cannot ask Keycloak to; choose **Continue with single sign-on** again in the same browser and check that Keycloak asks you to sign in again, as it asks for a name and password in the test realm; in a realm that signs in another way, check that the old Keycloak session is not reused.

### Add the settings

Add these blocks to `config/neburyx.yaml`, at the top level, beside `sources`, in place of the user-based blocks above. Use your provider's issuer address and client ID and your own group names. The `server` lines are those of [TLS at a reverse proxy](#tls-at-a-reverse-proxy); for loopback, take the `server` lines of the [loopback block](#loopback-add-the-sign-in-settings).

<!-- identity:mapping-sso -->
```yaml
auth:
  mode: sso
  sso:
    issuer: "https://id.example.com"
    client_id: neburyx
    client_secret_env: NEBURYX_OIDC_CLIENT_SECRET
    roles:
      administrator: [neburyx-administrators]
      investigator: [neburyx-investigators]
      viewer: [neburyx-viewers]
server:
  public_url: "https://neburyx.example.test"
  trusted_proxies: ["172.31.250.10/32"]
```

[The mapping guide](mapping-guide.md#the-auth-section) lists every key and its limits. Put the secret in `source.env` under that variable's name, never in `neburyx.yaml`. A restart does not re-read `source.env`: after you add or change the secret, recreate the application with `docker compose up --wait --force-recreate api`. The server does not start when the variable is unset or empty. It does not call the provider at start. Write the issuer exactly as the provider names itself. Both the server and the browsers must reach the provider. Its addresses are `https`; `http` is accepted for a loopback address only, such as `localhost`, `127.0.0.1` or `[::1]`, and under Compose the server looks such an address up inside its own container, not on your machine. To try a provider that runs on the same machine, the issuer's host name must reach the provider both from the container and from the browser: `localhost` does not do both, since inside the container it is the container itself. Give the container a route to it, such as a forwarder container that joins the application's network namespace and passes the provider's port on (on Docker Desktop; on Linux Docker Engine `host.docker.internal` does not resolve unless `api` has `extra_hosts: ["host.docker.internal:host-gateway"]`, and the provider must then listen on an address the Docker bridge reaches, not only `127.0.0.1`; a Compose service with `network_mode: "service:api"` that runs `socat TCP-LISTEN:<port>,fork,reuseaddr TCP:host.docker.internal:<port>`; the port is the one the provider is published on, so the issuer `http://localhost:<port>/…` reaches it; after every restart or recreate of `api` recreate the forwarder too, with `docker compose up -d --force-recreate <forwarder service>`, because it stays attached to the old container's network and the sign-in fails with `identity.provider_failed` until you do; put the service in its own file, such as `compose.idp.yaml` with `services: { idpfwd: { image: alpine/socat, network_mode: "service:api", depends_on: { api: { condition: service_healthy } }, command: "TCP-LISTEN:<port>,fork,reuseaddr TCP:host.docker.internal:<port>" } }`, and add it to `COMPOSE_FILE` in `.env`, after the files already there), or run the provider as a Compose service under a name that also resolves in the browser (browsers resolve `*.localhost` names to your machine; `http` is accepted for `localhost`, `127.x.x.x` and `[::1]` only, so a name such as `keycloak.localhost` needs `https` and a private authority, see below). A browser trusts a private authority only once you have told it to, on each computer.

### A provider whose certificate a private authority signed

Do this before the first start, or recreate the application afterwards as below, when the provider's `https` certificate comes from your organization's own certificate authority and the application's container does not already trust it: the application then cannot verify the provider, and a sign-in fails when it contacts the provider, at its start or on its return. There is no setting for this in Neburyx. Give the application the authority's certificate through Node's `NODE_EXTRA_CA_CERTS`, which adds the authority to the roots that Node's own `https` connections trust, which the application's connection to the provider uses. Other outgoing connections of the application that do not bring a trust list of their own use it too, not only the provider's. The file is the authority's root certificate in PEM form, and the provider should send its own certificate and any intermediate ones; adding intermediates to the file can complete the chain for the application, but browsers need a chain they can check without it. Browsers also need to trust the authority themselves, on each computer, as for [the proxy's authority](#tls-at-a-reverse-proxy). If `source.env` already sets `NODE_EXTRA_CA_CERTS`, the entry below replaces it, so put the roots you still need in the same file.

Create the folder with `mkdir -p tls` if you made none, put the file in it as `tls/provider-ca.pem`, and make it readable by everyone with `chmod 0644 tls/provider-ca.pem`: it is a public certificate, and the application runs in the container as the user `node`, which cannot read a file only you can. If you need the provider's certificate made, give it the issuer's host name as a subject alternative name (`-addext "subjectAltName=DNS:<host>"` with `openssl`; the commands of [TLS at a reverse proxy](#choose-how-people-reach-it) make a certificate the same way), since the application checks the name against that. Then save this as `compose.ca.yaml`, next to `compose.yaml`:

<!-- identity:compose-ca -->
```yaml
services:
  api:
    environment:
      NODE_EXTRA_CA_CERTS: /etc/provider-ca/provider-ca.pem
    volumes:
      - type: bind
        source: ./tls/provider-ca.pem
        target: /etc/provider-ca/provider-ca.pem
        read_only: true
        bind:
          create_host_path: false
```

With `create_host_path: false` Compose refuses to start when the file is missing, instead of making a folder of that name. Add `compose.ca.yaml` to `COMPOSE_FILE` in `.env`, after the files it already lists: `compose.yaml:compose.tls.yaml:compose.ca.yaml` with the proxy of this guide (finish its steps 1 to 5 first, so that `compose.tls.yaml` exists), `compose.yaml:compose.ca.yaml` without it (add the line with `grep -q '^COMPOSE_FILE=' .env && echo "COMPOSE_FILE is already set; add compose.ca.yaml to it" || printf '\nCOMPOSE_FILE=compose.yaml:compose.ca.yaml\n' >> .env`). A `COMPOSE_FILE` set in your shell wins over `.env`: unset it. `docker compose config --services` must still list every service. Put the variable in this override and not in `source.env`: `migrate` reads that file as well and needs no trust in the provider.

On a first install, finish the steps up to [Start and sign in](#start-and-sign-in), with the settings, the secret and the overrides of your arrangement in place, and start the whole stack there. On a stack that already runs, a variable is read only when its process starts, so recreate the application: `docker compose up --wait --force-recreate api`. Then check, inside the application, that the variable names the mounted file and that this is a file the user it runs as can read:

<!-- identity:ca-check -->
```bash
docker compose exec api sh -c 'test "$NODE_EXTRA_CA_CERTS" = /etc/provider-ca/provider-ca.pem && test -f "$NODE_EXTRA_CA_CERTS" && test -r "$NODE_EXTRA_CA_CERTS" && echo ready'
```

On Docker Desktop this check cannot prove that the container's user can read the file: a file that only you can read may still show as readable, so keep the file at `0644` as above. Depending on the Docker and Compose versions, Compose may remove the old `api` container before it finds that a mounted file is missing, and then a recreate with the file absent leaves the application stopped until you put the file back; other versions refuse with `invalid mount config` and leave the old container running. Do not rely on either: check that the file is there before you recreate.

Without it, or with a file that does not hold the provider's authority, a sign-in fails. The certificate check can fail when the sign-in starts, and then the page says **Sign-in did not complete** with a support reference, and the log has `identity.provider_failed` with `outcome` `failed`, that reference as `traceId`, and a `code` such as `UNABLE_TO_VERIFY_LEAF_SIGNATURE` or `SELF_SIGNED_CERT_IN_CHAIN`, which are examples of the codes Node gives for a chain it cannot verify. If the provider's discovery succeeds and a later connection fails, the log has `identity.sign_in_failed` with the stage `provider` instead. The application stays up and keeps answering its other requests, and no session or account is made. The check that the application is ready does not contact the provider, so only a real sign-in shows that Node trusts the certificate: make one after the first start or after recreating the application. If the file is missing or cannot be read in the container, Node writes `Warning: Ignoring extra certs from` the path, `load failed` and the reason to the container's output at start (`docker compose logs api`) and carries on without it; a readable file that holds the wrong authority, or no certificate at all, gives no warning, only the failure above.

What was tested: Neburyx's own test started the application as a host process through the image's entry script, with the authority named in `NODE_EXTRA_CA_CERTS`, and signed a person in against Keycloak served over `https` with a certificate that authority signed; without the variable the sign-in failed as described, and the application stayed up. It did not run Compose, the mount, or the container user. A separate run followed the Compose steps above by hand, with a throwaway authority and a Keycloak over `https`; a browser does not trust such an authority unless you tell it to, so that run checked the browser's part of the sign-in only as far as the application's own pages.

### Start and sign in

Finish your [arrangement](#choose-how-people-reach-it) first: for TLS at a reverse proxy that is steps 1 to 5, the certificates, the proxy and the Compose settings; for the loopback arrangement nothing is needed beyond the mapping and the secret. Then start the stack with `docker compose up --wait` and open the address in `server.public_url` (if the stack already runs, add `--force-recreate api` so the changed mapping is read). Skip the invite: there is none with single sign-on, and each account is made at the person's first sign-in.

### Roles and teams

Nobody is invited: a person's account is made when they first sign in, and the provider's groups decide what they may do.

- A role is given by the groups that `roles` lists. A name matches a group exactly, letter case and spaces included. A person in groups of several roles gets the highest: Administrator, then Investigator, then Viewer.
- A person in none of the listed groups can sign in and sign out, and nothing else. The server starts with a warning (`identity.no_group_mapped`, at start for the whole mapping, not once per sign-in) when no group is listed for any role, which you get by leaving `roles` out or listing no group under it. With an `http` `public_url` under Compose it also logs `identity.cleartext_in_container` at every start: that is the loopback arrangement and is expected.
- A change of groups at the provider takes effect when the person next signs in, in any browser, and then applies to their other sign-ins too. Until then a sign-in already made keeps its role until it ends, at the latest after `auth.session.absolute_hours`. To shut someone out at once, [disable](#disable-or-let-a-person-back-in) their account, named as [Manage accounts](#manage-accounts) says.
- Each group the token names also makes a team, whether or not it gives a role, and a person leaves the teams of groups it no longer names. A team gives no access. A person's role shows under their name at the bottom of the sidebar; the console lists them to an Administrator, read-only, on the **Teams** tab of the **Users and access** page, with the number of people in each and the last sign-in that named its group. **Members** on a row lists those people, each with their role, status and the last sign-in that named the group for them. A person removed from a group at the provider stays in the team until they next sign in, and a sign-in whose group list could not be read leaves teams and their times as they were. The teams are kept in the application database's `teams` and `team_members` tables (read them with `docker compose exec db psql -U postgres -d neburyx`, for example `select u.display_name, t.name from team_members m join teams t on t.id = m.team_id join users u on u.id = m.user_id order by 1, 2`).

**If the provider cuts a long list of groups** out of the token, and says so (`hasgroups` or `_claim_names`), the person gets no role and loses one they had. The log has the warning `identity.groups_unreadable` with the cause `left-out`; set the provider to send fewer groups, such as only those the application uses. The same warning with the cause `invalid` means that the claim is not a list of names within [the limits](mapping-guide.md#the-auth-section). In both cases the person's teams stay as they were.

A token with no groups claim at all, for example because a needed scope is not asked for, also gives no role, takes the person out of the teams the provider made, and writes no warning.

### Sign out

**Sign out** ends the sign-in at Neburyx first (if it says that did not work, the end could not be confirmed, so try again) and then sends the browser to the provider to sign out there, where the provider names an end-session address. Register the origin of `server.public_url` followed by `/signin` as the sign-out return address (the post-logout redirect address). No ID token is sent with the request, so the provider may ask the person to confirm. Where the provider names no such address, or cannot be asked, the browser goes to the sign-in page and the person stays signed in at the provider.

Only **Sign out** does this. A sign-in that ends by itself leaves the person signed in at the provider, so **Continue with single sign-on** may then sign the next user of that browser in as them; a disabled account is refused. On a shared computer, choose **Sign out** and check that the provider has signed you out before you hand it over. If you arrive back at the sign-in page and the provider has not signed you out, sign out at the provider itself.

### If a sign-in does not complete

A sign-in that fails usually says so with a support reference. Where the sign-in page says **Sign-in did not complete**, **Identity provider timed out** or **Sign-in is unavailable right now** with a support reference, the server's log lines for that attempt carry it as `traceId`. A short message under the button, without a new reference, means the start was refused, for instance after too many attempts, or did not reach the server; a reference still on the page then belongs to the earlier attempt. An unavailable sign-in can also carry a reference that no log line holds, for example when many sign-ins are waiting or an earlier attempt of the same browser is still being completed; try again shortly. A missing log line alone does not say why. The log lines are:

- `identity.provider_failed`: the provider could not be reached, or did not answer as expected, when the sign-in was started (a connection that is cut, such as `ECONNRESET`, is one such case). Check the issuer address and that the server reaches it. The server keeps the provider's discovery answer once it has one, so a provider that stops after earlier sign-ins is not logged at once: the browser shows its own error page at the provider's address, and the line appears only once the server has to ask again (after a restart or a recreate). **Sign out** uses the same kept answer, so it logs this only where the server has none.
- `identity.sign_in_failed`: the sign-in failed on the way back, and `stage` says where. `state`: the attempt is no longer known, because it took more than 10 minutes, was already used, began in another browser or the server restarted. `provider`: the provider refused, or its answer or ID token was not accepted; check the client secret and the redirect address. `person`: the account is disabled, the token names no usable subject, or a later attempt replaced this one. The page is the same generic one for a disabled account as for a wrong secret, so only `stage` in the log tells the causes apart. `response`: the answer the provider sent back could not be read, for example because a parameter was repeated. `store`: the database did not keep the sign-in or its audit record.

### Known limits

There are two known limits. Both happen only when one browser starts a sign-in twice and the server's answers reach it out of order, and neither reaches another person's account:

- Coming back from the provider can say that the sign-in failed. No new sign-in is made; trying again works.
- An answer of the earlier attempt that is held back until after the later one has finished leaves the browser signed in as the earlier attempt's account.

So complete one attempt at a time, and check which account you choose at the provider.

## Break-glass account

With single sign-on, one local Administrator account can be kept for when the provider is down. It is the only account that signs in with a password, and only with `auth.mode: sso`; any other password sign-in is refused as if no such account existed. It has the sign-in name you choose, the display name **Emergency administrator**, and a password and an authenticator like those of [user-based mode](#join-and-sign-in).

The account signs in at its own page, [described below](#sign-in-with-it). Nothing in the application links to that page, so your administrators need to know its address. Keep at least one active Administrator that the provider gives roles to: the rule that the last active Administrator cannot be disabled counts this account too, so it does not stop you from disabling the last provider-backed one. Nor does it stop a change of groups at the provider from taking the role from the last one at their next sign-in: this account is what is left then.

### Before you make it

The account needs the authenticator key, which single sign-on otherwise does not. [Make the key](#make-the-authenticator-key), then add its name to the mapping, with the addresses the sign-in is to be open to. The addresses below are examples from a range reserved for documentation: replace them with your administrators' own, or nobody gets in. On Docker Desktop, a browser on the same machine reaches the application through the gateway of the Compose network, so the address the application sees is something like `172.18.0.1`, not `127.0.0.1`: read it with `docker network inspect <network> --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}'`, where `<network>` is the network of the `api` service (`docker network ls` lists them).

<!-- identity:mapping-break-glass -->
```yaml
auth:
  totp_key_env: NEBURYX_TOTP_KEY
  break_glass:
    allowed_cidrs: ["192.0.2.0/24", "2001:db8::/48"]
```

Put these keys inside the `auth` block you already have, beside its other keys: with single sign-on, `auth` then holds `mode`, `sso`, `totp_key_env` and `break_glass` side by side, and a second `auth:` line would repeat the key. The key comes from `source.env`, which a restart does not re-read, so recreate the application, as the key section does: `docker compose up --wait --force-recreate api`. Do this before you make the account, and only once single sign-on has started.

`allowed_cidrs` lists the addresses and ranges, IPv4 or IPv6, that the account's sign-in is open to. A request from any other address, or whose address cannot be told, is refused before any name, limit or password is looked at, and queues an `access.denied` event with no name. Other unauthenticated requests write `access.denied` rows too, with no address or reason, so a row alone does not show an allowlist refusal. Expect more of these than you made attempts: one click of **Continue** can write several, and so can loading the page or a session ending, because each request that is refused for its address writes one. They name nobody, so tell them apart from an attack by the time and by there being no sign-in name. The address checked is the one the server resolves for the client: behind a proxy, set `server.trusted_proxies` and have the proxy overwrite `X-Forwarded-For` with the client's address, or the proxy's address is checked. With `break_glass` left out, or with it present but no `allowed_cidrs`, every address the server can tell is admitted, which leaves the account open to guessing from anywhere; one it cannot tell is always refused. An empty list, or an entry that is not an address or range, stops the server from starting.

Once the account exists the server needs the key at every start. It does not start when the variable is unset or does not hold 32 bytes in base64, when the key does not open the account's authenticator, or when the account has no password and authenticator. No message holds a value. Keep a copy of the key. If you cannot put the original back, remove the old `NEBURYX_TOTP_KEY` line from `source.env` (the key command leaves an existing line alone), make a new key with the command above, run `create --replace` below with it in place, and recreate the application: `--replace` runs while the application is down, as long as the database is reachable. The start message tells the causes apart: a missing `auth.totp_key_env` setting, a variable that is unset or invalid, a key that does not open the authenticator, and an account with no password and authenticator, for which it names `create --replace`.

### Make it

Run this on the host, in a private interactive terminal; the database must be reachable and migrated, and the application must have started once with single sign-on:

<!-- identity:break-glass-create -->
```bash
docker compose run --rm --no-deps api admin break-glass create
```

It asks for a sign-in name (3 to 64 of the letters `a` to `z`, digits and `. _ @ -`), a password twice (12 to 128 characters, not a common one), then **prints the authenticator key and its address in the terminal** and asks for a current code of it. Add the key to your authenticator app and keep the terminal's output private. Nothing is saved until the code is right, and then the account, its credentials and its audit event are saved together. On success it prints "The break-glass account &lt;name&gt; is created." (with `--replace`: "…has a new password and authenticator. Its sessions are ended."). The code that proved it is used up, so sign in later with the code of the next 30-second window. The command is refused when `auth.mode` is not `sso`, when the key is not set, when there is no interactive terminal, when the account already exists, and when an active local account already has the sign-in name. There is at most one break-glass account. It exits 0 when done, 1 when refused and 2 for wrong arguments.

### Replace or unlock

<!-- identity:break-glass-replace -->
```bash
docker compose run --rm --no-deps api admin break-glass create --replace
```

`--replace` asks, in a terminal, for a new password and a new authenticator for the account that exists, which keeps its sign-in name. It ends every sign-in of the account, clears its count of failed attempts, and stops the old authenticator working. Choose a different password where the old one may be exposed: the command accepts the same one again. It is refused where there is no account. Use it when either factor is lost or exposed. A recovery link does not apply to this account.

<!-- identity:break-glass-unlock -->
```bash
docker compose run --rm --no-deps api admin break-glass unlock
```

`unlock` needs neither a terminal nor the key. It records the time; the running server then forgets the break-glass limits of every client address, the limit on the account's password changes and the failures it has counted toward the alert. An address can try again at once only if the shared limit below has room. It changes no password and ends no sign-in. It prints "The sign-in limits of the break-glass account are cleared." and exits 0, and a client address that was slowed can try again at once after it, which is what the integration test of `unlock` proves with the server running. It says so and does nothing where there is no account, and points to `--replace` where the account has no password and authenticator.

### Sign in with it

The account signs in at `/signin/local`, after the address in `server.public_url`: for `https://neburyx.example.org` that is `https://neburyx.example.org/signin/local`. The normal sign-in page and the rest of the application do not link to it, so write the address down where your administrators will find it during an outage. The page does not need the provider, and it works only where `auth.mode` is `sso`: where it is not, the browser is sent on to `/signin` and sends nothing.

The page is headed **Emergency sign-in**. It says: "For the emergency administrator only. Use it when single sign-on is unavailable." and "Every sign-in here is recorded in the audit log and shown to administrators." The page says more than the product does: the sign-ins are in the audit log as `auth.break_glass.signin`, but no page or route of the application shows the audit log to administrators. Read it from the database, as [What is recorded](#what-is-recorded) shows. It shows no organization name and no single sign-on button. It has two steps, as the sign-in of [user-based mode](#join-and-sign-in) has:

1. The page says "Step 1 of 2. A one-time code follows." Enter the sign-in name you chose and the password, then choose **Continue**.
2. The page says "Step 2 of 2. Open your authenticator app and type the 6-digit code." Type the code, then choose **Sign in**. **Back to the sign-in name and password** returns to step 1.

After a sign-in the browser goes to the page the person was on when the session ended, where the application kept it, or to the start page. The person is the **Emergency administrator**, an Administrator, and the menu that opens from their name offers **Account** and **Sign out**.

What the page says when a step does not succeed:

| The page says | When |
|---|---|
| Sign-in failed. Check your details and try again. | A wrong name or password (the password step always goes on to the code step, and fails there), a wrong code, or a request from an address `allowed_cidrs` does not admit. Every one of these reads the same, and the page returns to step 1 with the fields empty. |
| Too many attempts. Try again in a few seconds. | The limit of one password attempt in 10 seconds from a client address, or another sign-in limit, refused the step. At step 1 the name stays and the password is cleared. At step 2 the page stays where it is with the code cleared, because the code was not judged. Wait, then try again. |
| Sign-in is unavailable right now. Try again shortly. | The server is busy (the shared `total` limit has no room, see [How it is protected](#how-it-is-protected)), the audit record could not be written, the server failed, or the page could not reach it. At step 2 the page returns to step 1. |

**Sign out** ends the sign-in and goes to `/signin/local`, never to the provider, which may be down. The same page is where a tab that is open goes when the sign-in ends by itself, after the idle time or the longest time of [Lockout, limits and sessions](#lockout-limits-and-sessions) (the account's sessions are made like everyone else's), or when the person signs out in another tab; it says "Your session ended. Sign in again to continue." An open tab keeps showing the application until it makes a request to the server (some pages make none, so it may stay for a while). A tab that is reloaded afterwards shows `/signin` with "Your session ended. Sign in again to continue." (a tab opened new does not show the notice), and its only action needs the provider, so go to `/signin/local` yourself. People who sign in at the provider are sent to `/signin` as before.

### How it is protected

- **It is never locked**, so that nobody can lock it out by guessing. Instead one password attempt in 10 seconds is admitted from a client address, whatever name is given, and clients that share an IPv4 address or an IPv6 /64 network share that one attempt. The limit `auth.sign_in_limits.total`, 300 in 60 seconds by default, applies as well, and single sign-on starts use it too. A password change by the account is limited to one in 10 seconds.
- **The shared limit can be used up.** Whoever sends enough requests, including ordinary sign-ins, can leave no room under `total` for the account, even a person who has the right password. `allowed_cidrs` keeps outsiders' requests from reaching the account's sign-in at all, but it does not reserve room under that limit.
- **An alert**: five failures within 15 minutes write one `identity.break_glass_alert` warning to the log and one `auth.break_glass.alert` audit event, queued, and no second one for 15 minutes after the warning, unless `unlock` or a restart resets it. A failure here is a refusal by the code step itself, after the allowlist and the request checks have passed, whatever sign-in name was given, or a password change refused for a wrong current password or code; an abandoned password step, a request the limits refused and a password the rules refused are not counted. Have your log monitoring tell someone when the warning appears. The alert holds no address and no sign-in name; the log line carries the account's ID as `userId`, and the audit event as its resource. The counts are held in the application's memory and start again with a restart or `unlock`.

### What is recorded

Events go to the built-in store, and also to the log as one JSON line each if you set `NEBURYX_AUDIT_SINKS=postgres,stdout` in `.env` and recreate the application ([the audit settings](audit-events.md#settings)). To read the built-in store, run `docker compose exec -T db psql -U postgres -d neburyx -c "select at, action, result from audit_events where action like '%break_glass%' order by at desc limit 20"`; the events of the host commands are written there and not to the log of the application. A successful sign-in is recorded as `auth.break_glass.signin`, written in the same transaction that makes the session, so a sign-in whose record cannot be kept does not happen. It holds the client address the request resolved to, which is personal data and is kept as long as the audit log. A code step refused for this account, including the one that follows a wrong password for a name that exists (the password step alone records nothing, so a person who stops after a wrong password leaves no row), is recorded as `auth.break_glass.signin` too, queued, with the address; a code step that names no account, such as one after an unknown sign-in name, is recorded as `auth.signin` with no address, and a refusal by a limit or the allowlist is not recorded as a sign-in at all (the allowlist queues `access.denied`). A missing row therefore does not show that nobody tried. The commands record `user.break_glass.create`, `user.break_glass.replace` and `user.break_glass.unlock`, as the system, with no name or secret. [The audit events](audit-events.md) lists them all.

## Limitations

What sign-in does not do, in one place. Each is also said where it applies.

- **It masks only what the mapping marks.** Grants decide which sources a person reads ([Give people access to sources](grants.md)), and every signed-in person sees the properties the mapping marks `pii` masked; only a person whose grant allows it can [turn masking off](grants.md#the-sensitive-properties-grant). A role hides nothing else unless a `hidden_types` rule names entity types or relationship types to hide from it ([restricted types](technical-architecture.md#restricted-types)): without one, a person who may read a source reads every type and every other property of it, and a person with no role (single sign-on only) reads nothing. Use sign-in for isolated testing, with people who may see all of what they are given, and not to protect a graph of real people.
- **An Administrator can read other people's investigations.** On the sources an Administrator holds a grant for, they can list everyone's investigations and open one read-only, without the owner's notes. Each such read is recorded ([the Administrator's view](technical-architecture.md#the-administrators-view)). Tell the people who use the deployment.
- **A change of a person's access ends what was made under it.** The role, the grants and the sensitive-properties grant make up a version of the person's access to a source. The next page of a list asked for after a change answers `CURSOR_INVALIDATED`. The download of an export made before a change of what the person may do on that source is refused (`access-changed`), and the refused download deletes the file: giving the access back does not bring it back, so the person makes the export again. A grant on another source does not affect it. An evidence pack made before any change of the person's role or grants, on any source, is refused too (`pack-access-changed`); the pack itself is kept and not altered. What a source's [type rules](technical-architecture.md#restricted-types) hide from the person is part of that version too: a change of the rules that changes it refuses every earlier export and evidence pack of that source made for them, one that names nothing hidden too. A turn of the assistant's chat made under other access to the source keeps the question the person typed and says that the access changed; its answer is not shown, whatever the mask. An upgrade from a release that kept no such version does the same to every export and evidence pack made with sign-in on: the downloads are refused.
- **Only a fresh database can start with it.** The mode is fixed at the first start and stored in the application database. An install that has already started without sign-in stays without it, and a server whose mapping names another mode does not start. Do not remove the `auth` block from the mapping and then run a release from before this check: that release does not compare the mode.
- **There is one copy of the application, and a restart forgets some things.** Sign-ins that are half done (a password step without its code, a start at the provider without its return), the counts of the request limits, and the break-glass limits and alert counts are held in the memory of the one process, and so is the proof that ties an invite or recovery page to its browser. A restart, or recreating it, drops them, so a person starts that sign-in again, and the limits count from zero. An invite page left open does not need its link again: its **Finish** shows "This setup timed out. Scan the new code, then enter the newest code from your authenticator." with a new key, the passwords you typed stay in the form, and the key it showed before stops working. What a recovery page left open does after a restart has not been tested; its link still works if it was not used. An account lock is stored and holds across a restart. Do not run two copies: each would count and remember its own.
- **There is no key rotation** for the authenticator key. With another key, nobody's stored authenticator can be read, and the log says so with `identity.authenticator_key_mismatch`; the [section on the lost key](#if-the-key-is-lost-or-changed) says what to do.
- **A lost factor is recovered by an Administrator or the host, not by the person.** The person cannot ask for it from the sign-in page: an Administrator on the Users page, or the host with a command, issues a recovery link, which the person opens on its own page. Which way depends on what is lost:

| Lost | What to do |
|---|---|
| The password (the authenticator is kept) | A [recovery link](#replace-a-lost-password-or-authenticator) with `--reset password`. |
| The authenticator (the password is kept) | A recovery link with `--reset authenticator`. |
| Both | [Disable the account and invite the same name again](#replace-an-account-or-change-its-role). The saved work stays with the old account; an Administrator can [move its investigations](#move-a-disabled-accounts-investigations). |
| The only Administrator, with both factors lost (user-based) | Invite a replacement Administrator under another name, have them sign in, then disable the old account. |
| The only Administrator at the provider (single sign-on) | Restore the person's groups at the provider; while the provider is down, use the break-glass account. `invite` is refused in this mode. |
| The break-glass password or authenticator | `admin break-glass create --replace`; a recovery link does not apply. |
| The authenticator key | [Put the original back, or make a new one](#if-the-key-is-lost-or-changed) and recover each account. With single sign-on only the break-glass account uses the key: after a new key is set, `admin break-glass create --replace` (see [Before you make it](#before-you-make-it)). |

- **What a page changes.** In user-based mode an Administrator invites a person, revokes an open invite, changes a local account's role, disables or enables it and issues its recovery links on the Users page, and the person's own invite link makes the account. With single sign-on the first sign-in makes it, the provider's groups set the role, and accounts are disabled from the host. No command changes a role: in user-based mode use the Users page, and with single sign-on change the person's groups at the provider.
- **Single sign-on follows the provider.** A change of groups applies at the person's next sign-in, a sign-in that ends by itself leaves the person signed in at the provider, and there are two [known limits](#known-limits) when one browser starts a sign-in twice.
- **The break-glass account is one account on one page.** It needs the key. `allowed_cidrs` is optional and closes the sign-in to other addresses, so set it. The account shares the overall request limit with everyone, and its sign-ins are in the audit log, which no page or route of the application shows; read it from the database. A deployment that cannot reach its provider and has not made the account has no way in until you make it from the host, so make it before you need it.
