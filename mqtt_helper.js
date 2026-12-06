const { makeServerKey } = require("./utils");
const mqtt = require("mqtt");
const fs = require("fs");

const addServer = function (servers, server, name) {
  const serverKey = makeServerKey(server);
  const serverExists = servers.some((s) => s.serverKey === serverKey);
  const mqttServer = serverExists
    ? servers.find((s) => s.serverKey === serverKey)
    : {
        serverKey,
        address: server.address,
        port: server.port,
        options: {},
        topics: []
      };
  if (server.user) mqttServer.options.username = server.user;
  if (server.password) mqttServer.options.password = server.password;
  if (server.ca)
    try {
      mqttServer.options.ca = fs.readFileSync(server.ca);
    } catch (err) {
      if (err.code === "ENOENT") {
        console.log(name + ": CA file not found!");
      } else if (err.code === "EACCES") {
        console.log(name + ": CA file permissions issue!");
      } else {
        console.log(name + ": Error accessing CA file: " + err);
      }
    }
  if(server.cert) 
    try {
      mqttServer.options.cert = fs.readFileSync(server.cert);
    } catch (err) {
      if (err.code === "ENOENT") {
        console.log(name + ": Cert file not found!");
      } else if (err.code === "EACCES") {
        console.log(name + ": Cert file permissions issue!");
      } else {
        console.log(name + ": Error accessing cert file: " + err);
      }
    }
  if(server.key) 
    try {
      mqttServer.options.key = fs.readFileSync(server.key);
    } catch (err) {
      if (err.code === "ENOENT") {
        console.log(name + ": Key file not found!");
      } else if (err.code === "EACCES") {
        console.log(name + ": Key file permissions issue!");
      } else {
        console.log(name + ": Error accessing key file: " + err);
      }
    }
  if (server.allowUnauthorized)
    mqttServer.options.rejectUnauthorized = false;

  if (server.clientId) mqttServer.options.clientId = server.clientId;
  mqttServer.topics.push(
    ...server.subscriptions
      .map((sub) => sub.topic)
      .filter((topic) => !mqttServer.topics.includes(topic))
  );

  if (!serverExists) {
    servers.push(mqttServer);
  }
};

const addServers = function (servers, mqttServers, name) {
  mqttServers.forEach((server) => {
    addServer(servers, server, name);
  });

  return servers;
};

const startClient = function (server, messageCallback, name) {
  console.log(
    `${name}: Starting client for ${server.address}:${server.port} user ${server.options.username}`
  );

  var mqttServer =
    (server.address.match(/^mqtts?:\/\//) ? "" : "mqtt://") + server.address;
  if (server.port) {
    mqttServer = mqttServer + ":" + server.port;
  }
  console.log(name + ": Connecting to " + mqttServer);

  const connectOptions = {
    keepalive: 15,
    reconnectPeriod: 2000,
    connectTimeout: 10000,
    clean: true,
    resubscribe: true,
    ...server.options
  };

  const client = mqtt.connect(mqttServer, connectOptions);
  server.client = client;

  let retired = false;
  let recoveryTimer = null;

  const clearRecoveryTimer = () => {
    if (recoveryTimer) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
  };

  const scheduleRecovery = (delayMs) => {
    if (retired || recoveryTimer || client.connected) {
      return;
    }
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (retired || client.connected) {
        return;
      }
      console.log(
        `${name}: ${server.serverKey} recovery triggered, restarting client`
      );
      retired = true;
      client.end(true);
      startClient(server, messageCallback, name);
    }, delayMs);
  };

  client.on("error", (err) => {
    if (retired) return;
    console.log(name + " " + server.serverKey + ": Error: " + err);
    if (!client.connected && !client.reconnecting) {
      scheduleRecovery(5000);
    }
  });

  client.on("offline", () => {
    if (retired) return;
    console.log(name + ": " + server.serverKey + " offline");
    if (!client.connected) {
      scheduleRecovery(client.reconnecting ? 60000 : 5000);
    }
  });

  client.on("close", () => {
    if (retired) return;
    console.log(name + ": " + server.serverKey + " connection closed");
    if (!client.connected) {
      scheduleRecovery(client.reconnecting ? 60000 : 5000);
    }
  });

  client.on("reconnect", () => {
    if (retired) return;
    server.value = "reconnecting"; // Hmmm...
    console.log(name + ": " + server.serverKey + " reconnecting");
  });

  client.on("connect", () => {
    if (retired) return;
    clearRecoveryTimer();
    console.log(name + " connected to " + mqttServer);
    console.log(name + ": subscribing to " + server.topics);
    if (server.topics.length > 0) {
      client.subscribe(server.topics, (err) => {
        if (err) {
          console.log(
            name + " " + server.serverKey + ": Subscribe error: " + err
          );
        }
      });
    }
  });

  client.on("message", (topic, payload) => {
    if (retired) return;
    messageCallback(server.serverKey, topic, payload.toString());
  });
};

const startClients = function (servers, messageCallback, name = "MMM-MQTT") {
  servers.forEach((server) => {
    if (!server.client) {
      startClient(server, messageCallback, name);
    }
  });
};

module.exports = { addServers, startClients };
