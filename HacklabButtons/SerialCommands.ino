// Discard an oversized line through LF so its suffix cannot become a command.
bool readSerialLine(String& line) {
  static char buffer[256];
  static size_t length = 0;
  static bool invalid = false;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      buffer[length] = '\0';
      length = 0;
      if (invalid) {
        invalid = false;
        Serial.println("ERROR");
        return false;
      }
      line = buffer;
      line.trim();
      return line.length() > 0;
    }
    if (!c || length >= sizeof(buffer) - 1) invalid = true;
    else buffer[length++] = c;
  }
  return false;
}

bool parseWiFiField(String& field) {
  field.trim();
  if (field.startsWith("\"")) {
    if (field.length() < 2 || !field.endsWith("\"")) return false;
    field = field.substring(1, field.length() - 1);
  }
  return field.indexOf('"') < 0;
}

bool configureWiFi(String args, bool connectNow) {
  args.trim();
  int separator = args.indexOf(',');
  if (args.startsWith("\"")) {
    int end = args.indexOf('"', 1);
    if (end < 0) return false;
    separator = args.indexOf(',', end + 1);
  }
  if (separator <= 0) return false;
  String ssid = args.substring(0, separator);
  String password = args.substring(separator + 1);
  if (!parseWiFiField(ssid) || !parseWiFiField(password) ||
      !ssid.length() || ssid.length() > 32 || password.length() > 64) return false;

  uint8_t index = 0;
  while (index < wifiNetworkCount && wifiNetworks[index].ssid != ssid) index++;
  if (index == MAX_WIFI_NETWORKS) return false;

  if (!connectNow) {
    wifiNetworks[index] = {ssid, password};
    if (index == wifiNetworkCount) wifiNetworkCount++;
    return true;
  }

  Serial.println("+WIFICONNECT:Connecting...");
  if (mqtt.connected()) {
    mqtt.publish(topicStatus.c_str(), "offline", true);
    mqtt.disconnect();
    statePublished = false;
  }
  WiFi.disconnect();
  WiFi.begin(ssid.c_str(), password.c_str());
  unsigned long started = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - started < 10000) {
    delay(50);
  }
  if (WiFi.status() != WL_CONNECTED) {
    WiFi.disconnect();
    return false;
  }

  WiFiCredential previous = wifiNetworks[index];
  uint8_t previousCount = wifiNetworkCount;
  wifiNetworks[index] = {ssid, password};
  if (index == wifiNetworkCount) wifiNetworkCount++;
  if (!saveWiFiCredentials()) {
    wifiNetworks[index] = previous;
    wifiNetworkCount = previousCount;
    WiFi.disconnect();
    return false;
  }
  Serial.print("+WIFICONNECT:Connected to ");
  Serial.println(ssid);
  Serial.print("+WIFICONNECT:IP: ");
  Serial.println(WiFi.localIP());
  return true;
}

void printSerialHelp() {
  Serial.println(F("AT, AT+HELP, AT+GMR, AT+RST, AT+CAPABILITIES, AT+SHOW"));
  Serial.println(F("AT+WIFISCAN, AT+WIFICONNECT=\"ssid\",\"password\" (connect and save)"));
  Serial.println(F("Boot setup only: AT+CONFIG, AT+SAVE, AT+START"));
  Serial.println(F("AT+DOWNLOAD=<path> (hex output, use download_data.py)"));
  Serial.println(F("AT+UPLOAD=<path>,<bytes>,<crc32> (boot setup, use upload_data.py)"));
  Serial.println(F("AT+WIFIADD=\"ssid\",\"password\", AT+WIFIREMOVE=<number from AT+SHOW>"));
  Serial.println(F("AT+MQTTHOST=<host>, AT+MQTTPORT=<1-65535>, AT+MQTTROOT=<topic>"));
  Serial.println(F("AT+MQTTUSER=<name>, AT+MQTTPASSWORD=<password>"));
}

void showSettings() {
  for (uint8_t i = 0; i < wifiNetworkCount; i++) {
    Serial.printf("+WIFI:%u,%s\n", i + 1, wifiNetworks[i].ssid.c_str());
  }
  Serial.print("+MQTTHOST:"); Serial.println(mqttHost);
  Serial.print("+MQTTPORT:"); Serial.println(mqttPort);
  Serial.print("+MQTTUSER:"); Serial.println(mqttUser);
  Serial.print("+MQTTROOT:"); Serial.println(mqttRoot);
}

// Zero denotes an invalid port or network number.
uint16_t parsePositiveNumber(const String& value) {
  uint32_t number = 0;
  for (size_t i = 0; i < value.length(); i++) {
    if (value[i] < '0' || value[i] > '9') return 0;
    number = number * 10 + (value[i] - '0');
    if (number > 65535) return 0;
  }
  return number;
}

bool editSetting(const String& line) {
  int equals = line.indexOf('=');
  if (equals < 0) return false;
  String key = line.substring(0, equals);
  String value = line.substring(equals + 1);
  value.trim();

  if (key == "AT+WIFIADD") return configureWiFi(value, false);
  if (key == "AT+WIFIREMOVE") {
    uint16_t number = parsePositiveNumber(value);
    if (!number || number > wifiNetworkCount) return false;
    for (uint8_t i = number; i < wifiNetworkCount; i++) {
      wifiNetworks[i - 1] = wifiNetworks[i];
    }
    wifiNetworks[--wifiNetworkCount] = {};
  } else if (key == "AT+MQTTHOST" && value.length()) {
    mqttHost = value;
  } else if (key == "AT+MQTTPORT") {
    uint16_t port = parsePositiveNumber(value);
    if (!port) return false;
    mqttPort = port;
  } else if (key == "AT+MQTTUSER") {
    mqttUser = value;
  } else if (key == "AT+MQTTPASSWORD") {
    mqttPassword = value;
  } else if (key == "AT+MQTTROOT") {
    while (value.endsWith("/")) value.remove(value.length() - 1);
    if (!value.length() || value.indexOf('+') >= 0 || value.indexOf('#') >= 0) return false;
    mqttRoot = value;
  } else {
    return false;
  }
  return true;
}

bool transferAllowed(const String& path) {
  if (path == "/cert.pem" || path == "/patterns/README.md") return true;
  if (!path.startsWith("/patterns/") || !path.endsWith(".txt") ||
      path.length() < 15 || path.length() > 46) return false;
  for (size_t i = 10; i < path.length() - 4; ++i) {
    char c = path[i];
    if (!isAlphaNumeric(c) && c != '-' && c != '_') return false;
  }
  return true;
}

uint32_t transferCrc(uint32_t crc, uint8_t value) {
  crc ^= value;
  for (int bit = 0; bit < 8; ++bit)
    crc = (crc >> 1) ^ ((crc & 1) ? 0xedb88320UL : 0);
  return crc;
}

bool downloadFile(const String& path) {
  if (!littleFsMounted || !transferAllowed(path)) return false;
  File file = LittleFS.open(path, "r");
  if (!file || file.isDirectory() || file.size() > 8192) return false;
  size_t remaining = file.size();
  Serial.printf("+DOWNLOAD:%u\r\n", (unsigned)remaining);
  uint32_t crc = 0xffffffff;
  const char digits[] = "0123456789abcdef";
  while (remaining) {
    uint8_t bytes[96];
    char line[2 * sizeof(bytes) + 1];
    size_t count = remaining < sizeof(bytes) ? remaining : sizeof(bytes);
    if (file.read(bytes, count) != count) return false;
    for (size_t i = 0; i < count; ++i) {
      crc = transferCrc(crc, bytes[i]);
      line[2*i] = digits[bytes[i] >> 4];
      line[2*i+1] = digits[bytes[i] & 15];
    }
    line[2*count] = 0;
    Serial.println(line);
    remaining -= count;
    yield();
  }
  Serial.printf("+CRC32:%08lx\r\n", (unsigned long)~crc);
  return true;
}

// Acknowledge one hex line at a time to avoid overrunning the UART during flash writes.
bool receiveUpload(File& file, size_t remaining, uint32_t expected) {
  uint32_t crc = 0xffffffff;
  while (remaining) {
    Serial.println(F("+UPLOAD:READY"));
    String line;
    unsigned long started = millis();
    while (!readSerialLine(line)) {
      if (millis() - started >= 5000) return false;
      yield();
    }
    uint8_t bytes[96];
    size_t count = remaining < sizeof(bytes) ? remaining : sizeof(bytes);
    if (line.length() != count * 2) return false;
    for (size_t i = 0; i < count; ++i) {
      char pair[] = {line[2*i], line[2*i+1], 0};
      if (!isHexadecimalDigit(pair[0]) || !isHexadecimalDigit(pair[1])) return false;
      bytes[i] = strtoul(pair, nullptr, 16);
      crc = transferCrc(crc, bytes[i]);
    }
    if (file.write(bytes, count) != count) return false;
    remaining -= count;
  }
  file.flush();
  return !file.getWriteError() && ~crc == expected;
}

bool uploadFile(const String& args) {
  int comma = args.indexOf(',');
  if (!littleFsMounted || comma < 1) return false;
  String path = args.substring(0, comma);
  if (!transferAllowed(path)) return false;
  char* end;
  unsigned long size = strtoul(args.c_str() + comma + 1, &end, 10);
  if (!size || size > 8192 || *end != ',' || strlen(end + 1) != 8) return false;
  uint32_t expected = strtoul(end + 1, &end, 16);
  if (*end) return false;
  if (path.startsWith("/patterns/") && !LittleFS.exists("/patterns") &&
      !LittleFS.mkdir("/patterns")) return false;
  const char* temp = "/upload.tmp";
  File file = LittleFS.open(temp, "w");
  if (!file) return false;
  bool ok = receiveUpload(file, size, expected);
  file.close();
  if (ok && LittleFS.rename(temp, path)) return true;
  LittleFS.remove(temp);
  return false;
}

// Return true only when boot setup should end.
bool processATCommand(const String& line, bool bootSetup) {
  const String connectPrefix = "AT+WIFICONNECT=";
  bool ok = true;
  bool start = false;
  if (line == "AT+HELP") {
    printSerialHelp();
  } else if (line == "AT+SHOW" || line == "AT+CONFIG?") {
    showSettings();
  } else if (line == "AT+GMR") {
    Serial.println("HacklabButtons ESP8266 Firmware v1.0.0");
  } else if (line == "AT+RST") {
    Serial.println("OK");
    Serial.println("Restarting...");
    Serial.flush();
    ESP.restart();
    return false;
  } else if (line == "AT+CAPABILITIES") {
    Serial.println("+CAPABILITIES:WIFI");
  } else if (line == "AT+WIFISCAN") {
    Serial.println("Scanning Wi-Fi...");
    int count = WiFi.scanNetworks();
    for (int i = 0; i < count; i++) {
      Serial.print("+WIFISCAN:");
      Serial.println(WiFi.SSID(i));
    }
    WiFi.scanDelete();
    if (count < 0) {
      Serial.println("ERROR");
      return false;
    }
  } else if (line.startsWith(connectPrefix)) {
    ok = configureWiFi(line.substring(connectPrefix.length()), true);
    start = ok;
  } else if (line.startsWith("AT+DOWNLOAD=")) {
    ok = downloadFile(line.substring(12));
  } else if (bootSetup && line.startsWith("AT+UPLOAD=")) {
    ok = uploadFile(line.substring(10));
  } else if (bootSetup && line == "AT+SAVE") {
    ok = saveWiFiCredentials();
  } else if (bootSetup && line == "AT+START") {
    ok = wifiNetworkCount && mqttHost.length() && mqttRoot.length();
    start = ok;
  } else if (line != "AT" && !(bootSetup && line == "AT+CONFIG")) {
    ok = bootSetup && editSetting(line);
  }
  Serial.println(ok ? "OK" : "ERROR");
  return start;
}

void pollATCommands() {
  String line;
  if (readSerialLine(line)) processATCommand(line, false);
}

void runSerialSetup(bool required) {
  Serial.println(F("Send AT+CONFIG within 8 seconds for setup, AT+HELP for commands."));
  if (required) printSerialHelp();
  unsigned long startedAt = millis();
  while (required || millis() - startedAt < SERIAL_CONFIG_WINDOW_MS) {
    String line;
    if (readSerialLine(line)) {
      if (processATCommand(line, true)) return;
      if (line.startsWith("AT")) required = true;
    }
    yield();
  }
}
