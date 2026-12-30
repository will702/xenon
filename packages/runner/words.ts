/**
 * Words the `fuzz` tool asks for, and what it means when one of them answers. Only GET requests
 * for these ever leave; nothing here changes a target. Whether a file is what its name says is
 * for a person to judge, so each line says only that it answered.
 */
/** Places worth a look on a web server. */
export const places = [
  "admin", "login", "signin", "logout", "register", "signup", "account", "profile", "user", "users",
  "dashboard", "console", "panel", "manage", "manager", "cms", "wp-admin", "wp-login.php", "xmlrpc.php",
  "api", "api/v1", "api/v2", "api/v3", "graphql", "rest", "swagger", "swagger/index.html", "swagger-ui", "swagger-ui.html",
  "openapi.json", "openapi.yaml", "api-docs", "v2/api-docs", "v3/api-docs", "docs", "redoc", "redoc.html", "spec", "wsdl",
  "v1", "v2", "health", "healthz", "status", "ping", "version", "info", "debug", "test", "dev", "staging", "beta", "old", "new",
  "backup", "backups", "bak", "dump", "db", "database", "sql", "exports", "import", "upload", "uploads", "files", "download", "downloads",
  "media", "assets", "static", "public", "private", "secret", "secrets", "internal", "config", "configuration", "settings", "setup", "install",
  "env", "environment", "cgi-bin", "vendor", "node_modules", "bower_components", "composer.json", "package.json",
  "oauth", "oauth/authorize", "oauth/token", "token", "auth", "authentication", "sso", "cas", "saml", "saml/metadata", "idp", "shibboleth",
  "metrics", "actuator", "actuator/env", "actuator/health", "actuator/metrics", "actuator/info", "actuator/mappings", "actuator/heapdump",
  "jmx-console", "manager/html", "host-manager/html", "solr", "solr/admin", "elasticsearch", "kibana", "jenkins", "hudson", "grafana",
  "prometheus", "zabbix", "phpmyadmin", "pma", "adminer", "adminer.php", "mysqladmin", "pgadmin", "couchdb",
  "webshell", "shell", "cmd", "exec", "eval", "proxy", "redirect", "go", "url", "next", "return", "callback", "webhook", "hooks",
  "ci", "cd", "build", "deploy", "travis", "circleci", "docker", "kubernetes", "k8s", "etcd", "consul", "vault", "nomad", "rabbitmq",
  "service", "services", "soap", "restapi", "feed", "rss", "search", "find", "query", "list", "items", "cart", "checkout", "order", "orders",
  "invoice", "invoices", "payment", "payments", "billing", "report", "reports", "audit", "log", "logs", "error", "errors", "trace",
  "monitor", "monitoring", "stat", "stats", "statistics", "analytics",
];
/** Files that should never be public. */
export const leaks = [
  ".env", ".env.bak", ".env.local", ".env.dev", ".env.production", ".env.staging", ".env.sample",
  ".git/config", ".git/HEAD", ".git/index", ".svn/entries", ".svn/wc.db", ".hg/hgrc", ".DS_Store", "Thumbs.db",
  "web.config", "web.config.bak", "config.php", "config.php.bak", "config.inc.php", "config.ini", "config.yml", "config.yaml",
  "config.json", "config.xml", "config.txt", "settings.py", "settings.py.bak", "localsettings.py", "app.config", "machine.config",
  "Global.asax", "Global.asax.bak", "php.ini", "wp-config.php", "database.yml", "django", ".htaccess", ".htpasswd", ".npmrc",
  "phpinfo.php", "info.php", "test.php", "index.php.bak", "index.php.old", "server-status", "server-info", "nginx_status", "stub_status",
  "backup.zip", "backup.tar", "backup.tar.gz", "backup.sql", "backup.sql.gz", "db.sql", "db.sql.gz", "database.sql", "dump.sql", "dump.sql.gz",
  "site.zip", "site.tar.gz", "www.zip", "web.zip", "app.zip", "release.zip", "dist.zip", "src.zip", "source.zip", "code.zip", "archive.zip",
  "data.zip", "upload.zip", "uploads.zip", "files.zip", "backups.zip", "backups.tar.gz", "bak.zip", "bak.sql",
  ".sql", ".tar", ".tar.gz", ".tgz", ".zip", ".bak", ".old", ".orig", ".swp",
  "id_rsa", "id_ed25519", "private.key", "credentials", "credentials.json", "secrets.json", "secrets.yaml", ".aws/credentials", ".ssh/authorized_keys",
];
/** A public path of a kind that says something, by its pattern; its level and what it means. First match wins. */
export const telling: { id: string; on: RegExp; level: "error" | "warning" | "note"; why: string; page?: true }[] = [
  { id: "git-folder", on: /\/\.git\//, level: "error", why: "A Git folder is readable. It can hold source code and credentials." },
  { id: "env-file", on: /\/\.env(\.[\w-]+)?$/, level: "error", why: "An environment file is readable. It often holds database passwords and API keys." },
  { id: "vcs-folder", on: /\/\.(svn|hg)\//, level: "error", why: "A version-control folder is readable." },
  { id: "htaccess", on: /\/(\.htaccess|\.htpasswd)$/, level: "error", why: "A web server's access file is readable." },
  { id: "private-key", on: /\.(pem|key|p12|pfx)$|\/id_(rsa|dsa|ecdsa|ed25519)$|\.ssh\/|\.aws\//, level: "error", why: "A private key or credential file answers." },
  { id: "app-config", on: /^[\w.-]*(wp-config|config|database|localsettings|settings|machine|global)\.\w+(\.(bak|old|orig|save))?$/, level: "error", why: "An application's configuration file answers." },
  { id: "db-dump", on: /\.(sql|dump)(\.gz|\.zip)?$/, level: "error", why: "A database dump answers." },
  { id: "diagnostic-page", on: /\/(phpinfo|info|test)\.php$/, level: "error", why: "A diagnostic page answers. It can show secrets and inner addresses.", page: true },
  { id: "status-page", on: /\/server-status|\/server-info|\/nginx_status|\/stub_status|\/actuator\/(env|heapdump|dump|mappings)$|\/jmx-console/, level: "error", why: "A status page meant for the operators is public.", page: true },
  { id: "backup-file", on: /\.(bak|old|orig|save|swp)$|~$/, level: "warning", why: "A backup or editor file answers." },
  { id: "archive", on: /\.(zip|tar|tgz|7z|rar)$|\.tar\.gz$/, level: "warning", why: "An archive answers. What it holds is for a person to judge." },
  { id: "dependency-file", on: /\/(package|composer)\.json$|\/(package-lock|yarn\.lock|composer\.lock|Gemfile\.lock|Pipfile|requirements)\.(json|lock|txt)$/, level: "note", why: "A dependency file is readable. It names the software and its versions." },
  { id: "build-file", on: /\/(web\.config|\.gitlab-ci\.yml|Dockerfile|Jenkinsfile|\.npmrc|\.gitignore|crossdomain\.xml|clientaccesspolicy\.xml)$/, level: "note", why: "A build or policy file is readable." },
  { id: "api-docs", on: /\/(swagger|api-docs|openapi|v[23]\/api-docs|graphql|redoc)(\/|\.|$)/i, level: "note", why: "API documentation is public." },
  { id: "ds-store", on: /\/\.DS_Store$/, level: "note", why: "A folder listing of macOS is readable." },
];
