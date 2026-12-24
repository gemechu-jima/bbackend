const { Sequelize } = require("sequelize");
const path = require("path");
const env = require("./env");

let sequelize;

const commonOptions = {
  logging: false,
  define: {
    timestamps: true,
    underscored: true,
    freezeTableName: true,
  },
  pool: {
    max: 5,
    min: 0,
    acquire: 30000,
    idle: 10000,
  },
};

const provider = (process.env.DB_PROVIDER || "neon").toLowerCase();

if (process.env.DATABASE_URL) {
  if (provider === "neon" || provider === "supabase") {
    // Neon and Supabase: existing working WebSocket approach
    const neon = require("@neondatabase/serverless");
    const ws = require("ws");

    neon.neonConfig.webSocketConstructor = ws;

    sequelize = new Sequelize(process.env.DATABASE_URL, {
      ...commonOptions,
      dialect: "postgres",
      dialectModule: neon,
    });

    console.log(`🐘 Using ${provider} PostgreSQL (WebSocket)`);
  } else if (provider === "selfhosted") {
    // Self-hosted: standard PostgreSQL driver
    sequelize = new Sequelize(process.env.DATABASE_URL, {
      ...commonOptions,
      dialect: "postgres",
      dialectModule: require("pg"),
      dialectOptions:
        process.env.DB_SSL === "true"
          ? {
              ssl: {
                require: true,
                rejectUnauthorized: false,
              },
            }
          : {},
    });

    console.log("🐘 Using Self-hosted PostgreSQL (Standard Driver)");
  } else {
    throw new Error(`Unsupported database provider: ${provider}`);
  }
} else if (env.app.nodeEnv === "development") {
  sequelize = new Sequelize({
    dialect: "sqlite",
    storage:
      env.database.storage || path.join(process.cwd(), "database.sqlite"),
    logging: false,
    define: commonOptions.define,
  });

  console.log("📦 Using Local SQLite Database");
} else {
  const isPostgres = env.database.dialect === "postgres";

  sequelize = new Sequelize(
    env.database.database,
    env.database.username,
    env.database.password,
    {
      ...commonOptions,
      host: env.database.host,
      port: env.database.port,
      dialect: isPostgres ? "postgres" : "mysql",
      dialectOptions: env.database.ssl
        ? {
            ssl: {
              require: true,
              rejectUnauthorized: false,
            },
          }
        : {},
    },
  );
}

module.exports = sequelize;
module.exports.sequelize = sequelize;
module.exports.Sequelize = Sequelize;
module.exports.default = sequelize;
