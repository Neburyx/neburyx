\getenv migration_password NEBURYX_DB_MIGRATION_PASSWORD
\getenv app_password NEBURYX_DB_APP_PASSWORD

CREATE ROLE neburyx_migrate LOGIN PASSWORD :'migration_password';
CREATE ROLE neburyx_app LOGIN PASSWORD :'app_password';
CREATE DATABASE neburyx OWNER neburyx_migrate;
