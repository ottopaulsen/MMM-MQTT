Module.register("MMM-MQTT", {
  log: function (...args) {
    if (this.config.logging) {
      args.forEach((arg) => Log.info(arg));
    }
  },

  getScripts: function () {
    return [
      this.file("./jsonpointer.js"),
      this.file("./topics_match.js"),
      this.file("./utils.js")
    ];
  },

  // Default module config
  defaults: {
    mqttServers: [],
    logging: false,
    useWildcards: false,
    bigMode: false,
    playSoundCommand: "aplay -D plughw:0,0" // Used on the Raspberry Pi, where Electron blocks autoplay
  },

  start: function () {
    Log.info(this.name + " started.");
    this.subscriptions = this.makeSubscriptions(this.config.mqttServers);

    this.openMqttConnection();
    setInterval(() => {
      this.updateDom(100);
    }, 5000);
    setInterval(() => {
      this.sendSocketNotification("MQTT_PING");
    }, 15000);
  },

  makeSubscriptions: function (mqttServers) {
    this.log(
      `${this.name}: Setting up connection to ${mqttServers.length} servers`
    );
    return mqttServers.flatMap((server) => {
      this.log(
        `${this.name}: Adding config for ${server.address} port ${server.port} user ${server.user}`
      );
      return server.subscriptions.map((subscr) => {
        return this.makeSubscription(makeServerKey(server), subscr);
      });
    });
  },

  makeSubscription: function (key, sub) {
    return {
      serverKey: key,
      label: sub.label,
      topic: sub.topic,
      decimals: sub.decimals,
      decimalSignInMessage: sub.decimalSignInMessage,
      jsonpointer: sub.jsonpointer,
      suffix: typeof sub.suffix == "undefined" ? "" : sub.suffix,
      value: "",
      time: Date.now(),
      maxAgeSeconds: sub.maxAgeSeconds,
      sortOrder: sub.sortOrder || 10, // TODO: Fix sort order i * 100 + j
      row: sub.row,
      hideWhen: sub.hideWhen,
      colors: sub.colors,
      conversions: sub.conversions,
      multiply: sub.multiply,
      divide: sub.divide,
      broadcast: sub.broadcast,
      hidden: sub.hidden,
      sounds: sub.sounds, // List of { soundValue, soundFile } to play on matching values
      soundTime: null // Timestamp of the message that last triggered a sound
    };
  },

  openMqttConnection: function () {
    this.sendSocketNotification("MQTT_CONFIG", this.config);
  },

  setSubscriptionValue: function (subscriptions, payload, useWildcards) {
    const savedValues = new Map(Object.entries(JSON.parse(payload)))
    for (let i = 0; i < subscriptions.length; i++) {
      sub = subscriptions[i];
      const savedValue = savedValues.get(sub.serverKey + "-" + sub.topic)
      if (savedValue &&
        (sub.serverKey == savedValue.serverKey && useWildcards
          ? topicsMatch(sub.topic, savedValue.topic)
          : sub.topic == savedValue.topic)
      ) {
        var value = savedValue.value;

        if (sub.broadcast) {
          this.sendNotification("MQTT_MESSAGE_RECEIVED", savedValue);
        }

        // Extract value if JSON Pointer is configured
        if (sub.jsonpointer) {
          value = get(JSON.parse(value), sub.jsonpointer);
        }

        // Convert decimal point
        if (sub.decimalSignInMessage) {
          value = value.replace(sub.decimalSignInMessage, ".");
        }

        // Multiply or divide
        value = this.multiply(sub, value);

        // Round if decimals is configured
        if (isNaN(sub.decimals) == false) {
          if (isNaN(value) == false) {
            value = Number(value).toFixed(sub.decimals);
          }
        }
        sub.value = value;
        sub.time = savedValue.time;

        // Play a sound once when a fresh message arrives with a trigger value.
        // Each entry in sounds pairs a soundValue with a soundFile, so different
        // values can play different sounds. Comparing savedValue.time avoids
        // replaying on unrelated topic updates, since every MQTT_PAYLOAD carries
        // the full set of saved values.
        if (sub.sounds && sub.soundTime !== savedValue.time) {
          const match = sub.sounds.find(
            (s) => ("" + value).trim() === ("" + s.soundValue).trim()
          );
          if (match && match.soundFile) {
            sub.soundTime = savedValue.time;
            this.playSound(match.soundFile);
          }
        }
      }
    }
    return subscriptions;
  },

  socketNotificationReceived: function (notification, payload) {
    if (notification === "MQTT_REQUEST_CONFIG") {
      this.openMqttConnection();
      return;
    }
    if (notification === "MQTT_PAYLOAD") {
      if (payload != null) {
        this.log("Received message: ", payload);
        this.setSubscriptionValue(
          this.subscriptions,
          payload,
          this.config.useWildcards
        );
        this.updateDom();
      } else {
        Log.info(this.name + ": MQTT_PAYLOAD - No payload");
      }
    }
  },

  getStyles: function () {
    return ["MQTT.css"];
  },

  playSound: function (soundFile) {
    // Browser audio works on the desktop. On the Raspberry Pi, Electron blocks
    // autoplay, so the node helper also plays the file with a shell command.
    const sound = document.createElement("audio");
    sound.src = this.file(soundFile);
    sound.setAttribute("autoplay", true);
    sound.loop = false;
    sound.volume = 1.0;
    sound.play().catch((err) => {
      Log.warn(this.name + ": Could not play sound in browser: " + err.message);
    });

    this.sendSocketNotification("MQTT_PLAY_SOUND", {
      soundFile: soundFile,
      command: this.config.playSoundCommand
    });
  },

  isValueTooOld: function (maxAgeSeconds, updatedTime) {
    return maxAgeSeconds
      ? updatedTime + maxAgeSeconds * 1000 < Date.now()
      : false;
  },

  getColors: function (sub) {
    if (!sub.colors || sub.colors.length == 0) {
      return {};
    }

    let colors;
    if (!Array.isArray(sub.colors)) {
        colors = sub.colors
    } else {
        for (i = 0; i < sub.colors.length; i++) {
            colors = sub.colors[i];
            if (sub.value < sub.colors[i].upTo) {
                break;
            }
        }
    }
  return colors;
  },

  multiply: function (sub, value) {
    if (!sub.multiply && !sub.divide) {
      return value;
    }
    if (!value) {
      return value;
    }
    if (isNaN(value)) {
      return value;
    }
    let res = (+value * (sub.multiply || 1)) / (sub.divide || 1);
    return isNaN(res) ? value : "" + res;
  },

  convertValue: function (sub) {
    if (!sub.conversions || sub.conversions.length == 0) {
      return sub.value;
    }
    for (i = 0; i < sub.conversions.length; i++) {
      if (("" + sub.value).trim() == ("" + sub.conversions[i].from).trim()) {
        return sub.conversions[i].to;
      }
    }
    return sub.value;
  },

  groupSubscriptionsByRow: function (subscriptions) {
    const rows = [];
    const groupedRows = new Map();

    subscriptions.forEach((sub) => {
      if (sub.row === undefined) {
        rows.push([sub]);
        return;
      }

      if (!groupedRows.has(sub.row)) {
        const row = [];
        groupedRows.set(sub.row, row);
        rows.push(row);
      }
      groupedRows.get(sub.row).push(sub);
    });

    return rows;
  },

  shouldHideRow: function (row, subscriptions) {
    return row.some((sub) => {
      if (!sub.hideWhen) {
        return false;
      }

      const conditionValue = subscriptions.find((candidate) => {
        return candidate.serverKey === sub.serverKey &&
          candidate.topic === sub.hideWhen.topic;
      });

      return Boolean(conditionValue &&
        ("" + conditionValue.value).trim() ===
          ("" + sub.hideWhen.value).trim());
    });
  },

  getDom: function () {
    if (this.config.bigMode) {
      return this.getWrapperBigMode(
        document,
        this.subscriptions,
        this.loaded,
        this.translate,
        this.name,
        this.getColors,
        this.isValueTooOld,
        this.convertValue
      );
    } else {
      return this.getWrapperListMode(
        document,
        this.subscriptions,
        this.loaded,
        this.translate,
        this.name,
        this.getColors,
        this.isValueTooOld,
        this.convertValue
      );
    }
  },

  getWrapperListMode(
    doc,
    subscriptions,
    loaded,
    translate,
    name,
    getColors,
    isValueTooOld,
    convertValue,
  ) {
    const wrapper = document.createElement("table");
    wrapper.className = "small";

    if (subscriptions.length === 0) {
      wrapper.innerHTML = loaded ? translate("EMPTY") : translate("LOADING");
      wrapper.className = "small dimmed";
      this.log(name + ": No values");
      return wrapper;
    }


    const visibleSubscriptions = subscriptions
      .filter((s) => !s.hidden)
      .sort((a, b) => {
        return a.sortOrder - b.sortOrder;
      });

    this.groupSubscriptionsByRow(visibleSubscriptions)
      .filter((row) => !this.shouldHideRow(row, subscriptions))
      .forEach(function (row) {

        var subWrapper = doc.createElement("tr");
        let disabled = false;

        row.forEach(function (sub) {
          const colors = getColors(sub);

          // Label
          var labelWrapper = doc.createElement("td");
          labelWrapper.innerHTML = sub.label;
          labelWrapper.className = "align-left mqtt-label";
          labelWrapper.style.color = colors.label;
          subWrapper.appendChild(labelWrapper);

          // Value
          const tooOld = isValueTooOld(sub.maxAgeSeconds, sub.time);
          var valueWrapper = doc.createElement("td");
          var setValueinnerHTML = convertValue(sub);
          valueWrapper.innerHTML = setValueinnerHTML;
          valueWrapper.className =
            "align-right medium mqtt-value " + (tooOld ? "dimmed" : "bright");
          valueWrapper.style.color = tooOld
            ? valueWrapper.style.color
            : colors.value;
          subWrapper.appendChild(valueWrapper);

          // Suffix
          var suffixWrapper = doc.createElement("td");
          suffixWrapper.innerHTML = sub.suffix;
          suffixWrapper.className = "align-left mqtt-suffix";
          suffixWrapper.style.color = colors.suffix;
          subWrapper.appendChild(suffixWrapper);
          disabled = disabled || setValueinnerHTML === "#DISABLED#";
        });

        if (!disabled) wrapper.appendChild(subWrapper);
      });
    return wrapper;
  },

  getWrapperBigMode(
    doc,
    subscriptions,
    loaded,
    translate,
    name,
    getColors,
    isValueTooOld,
    convertValue,
  ) {
    const wrapper = document.createElement("div");
    wrapper.className = "small";

    if (subscriptions.length === 0) {
      wrapper.innerHTML = loaded ? translate("EMPTY") : translate("LOADING");
      wrapper.className = "small dimmed";
      this.log(name + ": No values");
      return wrapper;
    }


    subscriptions
      .filter((s) => !s.hidden)
      .sort((a, b) => {
        return a.sortOrder - b.sortOrder;
      })
      .forEach(function (sub) {

        var subWrapper = doc.createElement("div");
        subWrapper.className = "mqtt-big";
        let colors = getColors(sub);

        // Label
        var labelWrapper = doc.createElement("div");
        labelWrapper.innerHTML = sub.label;
        labelWrapper.className = "align-center mqtt-big-label";
        labelWrapper.setAttribute("align", "left")
        labelWrapper.style.color = colors.label;
        subWrapper.appendChild(labelWrapper);

        // Value row
        var valueRowWrapper = doc.createElement("div");
        valueRowWrapper.className = "mqtt-big-value-row";
        valueRowWrapper.setAttribute("align", "center")
        subWrapper.appendChild(valueRowWrapper);

        // Value
        tooOld = isValueTooOld(sub.maxAgeSeconds, sub.time);
        var valueWrapper = doc.createElement("span");
        var setValueinnerHTML = convertValue(sub);
        valueWrapper.innerHTML = setValueinnerHTML;
        valueWrapper.className =
          "large mqtt-big-value " + (tooOld ? "dimmed" : "bright");
        valueWrapper.style.color = tooOld
          ? valueWrapper.style.color
          : colors.value;
          valueRowWrapper.appendChild(valueWrapper);

        // Suffix
        var suffixWrapper = doc.createElement("span");
        suffixWrapper.innerHTML = sub.suffix;
        suffixWrapper.className = " medium mqtt-big-suffix";
        valueRowWrapper.appendChild(suffixWrapper);
        subWrapper.style.color = colors.suffix;
        if (setValueinnerHTML !== "#DISABLED#") wrapper.appendChild(subWrapper);

      });
    return wrapper;
  }
});
