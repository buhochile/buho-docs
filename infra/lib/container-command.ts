/**
 * Docmost accepts its database only as one connection URL (DATABASE_URL), and the URL contains the password.
 * A value in the task definition would put the password back in plain text, so the task receives the parts
 * separately (the password from Secrets Manager) and this command, which replaces the image's CMD
 * (`pnpm start`; the image has no entrypoint), assembles the URL in the container's own shell and starts the app.
 * No person or script handles the password, and nothing is printed. `exec` makes the app the container's main
 * process, so signals and exit codes reach ECS as before.
 *
 * Needs DB_USER, DB_PASSWORD, DB_HOST, DB_PORT and DB_NAME in the environment. The password is generated
 * from letters, digits and underscores only (infra/lib/database.ts): it goes into a URL, and the app expands `$`
 * in environment values.
 */
const SCRIPT = [
  'export DATABASE_URL="postgresql://$DB_USER:$DB_PASSWORD@$DB_HOST:$DB_PORT/$DB_NAME"',
  "exec pnpm start",
].join("\n");

export const DATABASE_URL_COMMAND: string[] = ["sh", "-c", SCRIPT];
