
#include <ESP8266WiFi.h>
#include <WiFiClientSecureBearSSL.h>
#include <LittleFS.h>
#include <PubSubClient.h>
#include <Adafruit_NeoPixel.h>
#include <time.h>

// --------------------------------------------------
// Configuration
// --------------------------------------------------

// Settings are loaded from LittleFS at startup. MQTT values below are defaults.
const char* CONFIG_FILE = "/config.txt";
const uint8_t MAX_WIFI_NETWORKS = 5;
struct WiFiCredential {
  String ssid;
  String password;
};
WiFiCredential wifiNetworks[MAX_WIFI_NETWORKS];
uint8_t wifiNetworkCount = 0;
bool littleFsMounted = false;

String mqttHost = "mqtt.koodaa.net";
uint16_t mqttPort = 8883;
String mqttUser = "upload";
String mqttPassword = "upload";
String mqttRoot = "sjkhacklab/esp8266";
String topicStatus;
String topicInput0;
String topicInput1;
String topicLedStatus;
String topicLed1;
String topicLed2;
String topicLed3;

String mqttClientId;

// Inputs
const uint8_t PIN_D6 = D6;
const uint8_t PIN_D7 = D7;
const uint8_t PIN_LED_DATA = D5;
const uint8_t LED_COUNT = 8;
const uint8_t STATUS_LED_COUNT = 3;

Adafruit_NeoPixel statusLeds(LED_COUNT, PIN_LED_DATA, NEO_RGB + NEO_KHZ800);

const unsigned long DEBOUNCE_MS = 50;
const unsigned long SERIAL_CONFIG_WINDOW_MS = 8000;
String serialLine;

// --------------------------------------------------
// Root CA certificate
// Replace this with your MQTT server's CA certificate
// --------------------------------------------------

static const char ROOT_CA[] PROGMEM = R"EOF(
-----BEGIN CERTIFICATE-----
MIIFazCCA1OgAwIBAgIRAIIQz7DSQONZRGPgu2OCiwAwDQYJKoZIhvcNAQELBQAw
TzELMAkGA1UEBhMCVVMxKTAnBgNVBAoTIEludGVybmV0IFNlY3VyaXR5IFJlc2Vh
cmNoIEdyb3VwMRUwEwYDVQQDEwxJU1JHIFJvb3QgWDEwHhcNMTUwNjA0MTEwNDM4
WhcNMzUwNjA0MTEwNDM4WjBPMQswCQYDVQQGEwJVUzEpMCcGA1UEChMgSW50ZXJu
ZXQgU2VjdXJpdHkgUmVzZWFyY2ggR3JvdXAxFTATBgNVBAMTDElTUkcgUm9vdCBY
MTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIBAK3oJHP0FDfzm54rVygc
h77ct984kIxuPOZXoHj3dcKi/vVqbvYATyjb3miGbESTtrFj/RQSa78f0uoxmyF+
0TM8ukj13Xnfs7j/EvEhmkvBioZxaUpmZmyPfjxwv60pIgbz5MDmgK7iS4+3mX6U
A5/TR5d8mUgjU+g4rk8Kb4Mu0UlXjIB0ttov0DiNewNwIRt18jA8+o+u3dpjq+sW
T8KOEUt+zwvo/7V3LvSye0rgTBIlDHCNAymg4VMk7BPZ7hm/ELNKjD+Jo2FR3qyH
B5T0Y3HsLuJvW5iB4YlcNHlsdu87kGJ55tukmi8mxdAQ4Q7e2RCOFvu396j3x+UC
B5iPNgiV5+I3lg02dZ77DnKxHZu8A/lJBdiB3QW0KtZB6awBdpUKD9jf1b0SHzUv
KBds0pjBqAlkd25HN7rOrFleaJ1/ctaJxQZBKT5ZPt0m9STJEadao0xAH0ahmbWn
OlFuhjuefXKnEgV4We0+UXgVCwOPjdAvBbI+e0ocS3MFEvzG6uBQE3xDk3SzynTn
jh8BCNAw1FtxNrQHusEwMFxIt4I7mKZ9YIqioymCzLq9gwQbooMDQaHWBfEbwrbw
qHyGO0aoSCqI3Haadr8faqU9GY/rOPNk3sgrDQoo//fb4hVC1CLQJ13hef4Y53CI
rU7m2Ys6xt0nUW7/vGT1M0NPAgMBAAGjQjBAMA4GA1UdDwEB/wQEAwIBBjAPBgNV
HRMBAf8EBTADAQH/MB0GA1UdDgQWBBR5tFnme7bl5AFzgAiIyBpY9umbbjANBgkq
hkiG9w0BAQsFAAOCAgEAVR9YqbyyqFDQDLHYGmkgJykIrGF1XIpu+ILlaS/V9lZL
ubhzEFnTIZd+50xx+7LSYK05qAvqFyFWhfFQDlnrzuBZ6brJFe+GnY+EgPbk6ZGQ
3BebYhtF8GaV0nxvwuo77x/Py9auJ/GpsMiu/X1+mvoiBOv/2X/qkSsisRcOj/KK
NFtY2PwByVS5uCbMiogziUwthDyC3+6WVwW6LLv3xLfHTjuCvjHIInNzktHCgKQ5
ORAzI4JMPJ+GslWYHb4phowim57iaztXOoJwTdwJx4nLCgdNbOhdjsnvzqvHu7Ur
TkXWStAmzOVyyghqpZXjFaH3pO3JLF+l+/+sKAIuvtd7u+Nxe5AW0wdeRlN8NwdC
jNPElpzVmbUq4JUagEiuTDkHzsxHpFKVK7q4+63SM1N95R1NbdWhscdCb+ZAJzVc
oyi3B43njTOQ5yOf+1CceWxG1bQVs5ZufpsMljq4Ui0/1lvh+wjChP4kqKOJ2qxq
4RgqsahDYVvTH9w7jXbyLeiNdd8XM2w9U/t7y0Ff/9yi0GE44Za4rF2LN9d11TPA
mRGunUHBcnWEvgJBQl9nJEiU0Zsnvgc/ubhPgXRR4Xq37Z0j4r7g1SgEEzwxA57d
emyPxgcYxn/eR44/KJ4EBs+lVDR3veyJm+kXQ99b21/+jh5Xos1AnX5iItreGCc=
-----END CERTIFICATE-----
)EOF";

// --------------------------------------------------
// Objects
// --------------------------------------------------

BearSSL::X509List caCert(ROOT_CA);
BearSSL::WiFiClientSecure tlsClient;
PubSubClient mqtt(tlsClient);

// --------------------------------------------------
// Input handling
// --------------------------------------------------

struct InputState {
  uint8_t pin;
  String topic;

  bool rawState;
  bool stableState;

  unsigned long lastChange;
};

InputState inputs[] = {
  {PIN_D6, "", false, false, 0},
  {PIN_D7, "", false, false, 0}
};

const uint8_t INPUT_COUNT = sizeof(inputs) / sizeof(inputs[0]);

bool statePublished = false;

// --------------------------------------------------
// MQTT publishing
// --------------------------------------------------

void publishInput(uint8_t index) {
  bool active = !inputs[index].stableState;

  mqtt.publish(
    inputs[index].topic.c_str(),
               active ? "ON" : "OFF",
               true
  );

  Serial.printf(
    "%s = %s\n",
    inputs[index].topic.c_str(),
                active ? "ON" : "OFF"
  );
}

void publishAllStates() {
  for (uint8_t i = 0; i < INPUT_COUNT; i++) {
    publishInput(i);
  }

  statePublished = true;
}

int8_t hexDigitValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

bool parseHtmlColor(String value, uint8_t& red, uint8_t& green, uint8_t& blue) {
  value.trim();
  if (value.startsWith("#")) value.remove(0, 1);

  if (value.length() == 3) {
    int8_t r = hexDigitValue(value[0]);
    int8_t g = hexDigitValue(value[1]);
    int8_t b = hexDigitValue(value[2]);
    if (r < 0 || g < 0 || b < 0) return false;
    red = (uint8_t)(r * 17);
    green = (uint8_t)(g * 17);
    blue = (uint8_t)(b * 17);
    return true;
  }

  if (value.length() == 6) {
    int8_t digits[6];
    for (uint8_t i = 0; i < 6; i++) {
      digits[i] = hexDigitValue(value[i]);
      if (digits[i] < 0) return false;
    }
    red = (uint8_t)(digits[0] * 16 + digits[1]);
    green = (uint8_t)(digits[2] * 16 + digits[3]);
    blue = (uint8_t)(digits[4] * 16 + digits[5]);
    return true;
  }

  return false;
}

void clearStatusLed() {
  for (uint8_t i = 0; i < STATUS_LED_COUNT; i++) {
    statusLeds.setPixelColor(i, 0);
  }
  statusLeds.show();
}

void handleMqttMessage(char* topic, byte* payload, unsigned int length) {
  String receivedTopic(topic);
  bool setAll = receivedTopic == topicLedStatus;
  uint8_t ledIndex = 0;
  if (receivedTopic == topicLed1) {
    ledIndex = 0;
  } else if (receivedTopic == topicLed2) {
    ledIndex = 1;
  } else if (receivedTopic == topicLed3) {
    ledIndex = 2;
  } else if (!setAll) {
    return;
  }

  String colorCode;
  colorCode.reserve(length);
  for (unsigned int i = 0; i < length; i++) colorCode += (char)payload[i];

  uint8_t red, green, blue;
  if (!parseHtmlColor(colorCode, red, green, blue)) {
    Serial.print("Invalid LED color on ");
    Serial.println(topicLedStatus);
    return;
  }

  uint32_t color = statusLeds.Color(red, green, blue);
  if (setAll) {
    for (uint8_t i = 0; i < STATUS_LED_COUNT; i++) {
      statusLeds.setPixelColor(i, color);
    }
  } else {
    statusLeds.setPixelColor(ledIndex, color);
  }
  statusLeds.show();
  Serial.print(setAll ? "All status LEDs set to #" : "Status LED color set to #");
  Serial.println(colorCode);
}

// --------------------------------------------------
// Debouncing
// --------------------------------------------------

void readInputs() {
  unsigned long now = millis();

  for (uint8_t i = 0; i < INPUT_COUNT; i++) {

    bool reading = digitalRead(inputs[i].pin);

    if (reading != inputs[i].rawState) {
      inputs[i].rawState = reading;
      inputs[i].lastChange = now;
    }

    if (
      reading != inputs[i].stableState &&
      (now - inputs[i].lastChange >= DEBOUNCE_MS)
    ) {
      inputs[i].stableState = reading;

      // D6 changed: clear the indicator until the server responds with a color.
      //if (i == 0) {
      clearStatusLed();
      //}

      if (mqtt.connected() && statePublished) {
        publishInput(i);
      }
    }
  }
}

// --------------------------------------------------
// WiFi
// --------------------------------------------------

bool loadWiFiCredentials() {
  littleFsMounted = LittleFS.begin();
  if (!littleFsMounted) {
    Serial.println("Could not mount LittleFS");
    return false;
  }

  if (!LittleFS.exists(CONFIG_FILE)) {
    return false;
  }

  File file = LittleFS.open(CONFIG_FILE, "r");
  if (!file) {
    Serial.println("Could not read settings");
    return false;
  }

  String firstLine = file.readStringUntil('\n');
  firstLine.trim();
  String savedHost;
  String savedPort;
  String savedUser;
  String savedMqttPassword;
  String savedTopicPrefix;

  if (firstLine == "V2") {
    int savedCount = file.readStringUntil('\n').toInt();
    if (savedCount < 0) savedCount = 0;
    wifiNetworkCount = min(savedCount, (int)MAX_WIFI_NETWORKS);
    for (uint8_t i = 0; i < wifiNetworkCount; i++) {
      wifiNetworks[i].ssid = file.readStringUntil('\n');
      wifiNetworks[i].password = file.readStringUntil('\n');
      wifiNetworks[i].ssid.trim();
      wifiNetworks[i].password.trim();
    }
    savedHost = file.readStringUntil('\n');
    savedPort = file.readStringUntil('\n');
    savedUser = file.readStringUntil('\n');
    savedMqttPassword = file.readStringUntil('\n');
    savedTopicPrefix = file.readStringUntil('\n');
  } else {
    // Load the previous single-network format and migrate it on the next save.
    wifiNetworks[0].ssid = firstLine;
    wifiNetworks[0].password = file.readStringUntil('\n');
    wifiNetworks[0].password.trim();
    wifiNetworkCount = firstLine.length() ? 1 : 0;
    savedHost = file.readStringUntil('\n');
    savedPort = file.readStringUntil('\n');
    savedUser = file.readStringUntil('\n');
    savedMqttPassword = file.readStringUntil('\n');
    savedTopicPrefix = file.readStringUntil('\n');
  }
  file.close();
  savedHost.trim();
  savedPort.trim();
  savedUser.trim();
  savedMqttPassword.trim();
  savedTopicPrefix.trim();
  if (savedHost.length()) {
    mqttHost = savedHost;
    mqttUser = savedUser;
    mqttPassword = savedMqttPassword;
    if (savedPort.length()) {
      long parsedPort = savedPort.toInt();
      if (parsedPort > 0 && parsedPort <= 65535) mqttPort = (uint16_t)parsedPort;
    }
    if (savedTopicPrefix.length()) mqttRoot = savedTopicPrefix;
  }
  return wifiNetworkCount > 0;
}

bool saveWiFiCredentials() {
  if (!littleFsMounted) {
    littleFsMounted = LittleFS.begin();
  }
  if (!littleFsMounted) {
    Serial.println("Could not mount LittleFS; settings were not saved");
    return false;
  }

  File file = LittleFS.open(CONFIG_FILE, "w");
  if (!file) {
    Serial.println("Could not save Wi-Fi settings");
    return false;
  }

  file.println("V2");
  file.println(wifiNetworkCount);
  for (uint8_t i = 0; i < wifiNetworkCount; i++) {
    file.println(wifiNetworks[i].ssid);
    file.println(wifiNetworks[i].password);
  }
  file.println(mqttHost);
  file.println(mqttPort);
  file.println(mqttUser);
  file.println(mqttPassword);
  file.println(mqttRoot);
  file.close();
  Serial.println("Settings saved to LittleFS");
  return true;
}

void printSerialHelp() {
  Serial.println("Commands (115200 baud):");
  Serial.println("  CONFIG                 enter setup mode");
  Serial.println("  ADD WIFI <ssid>|<pw>   add Wi-Fi network (max 5)");
  Serial.println("  REMOVE WIFI <number>   remove a network (number from SHOW)");
  Serial.println("  SET MQTT HOST <host>   set MQTT broker hostname");
  Serial.println("  SET MQTT PORT <port>   set MQTT broker port");
  Serial.println("  SET MQTT USER <name>   set MQTT username");
  Serial.println("  SET MQTT PASSWORD <v>  set MQTT password");
  Serial.println("  SET MQTT ROOT <p>      set MQTT root topic (no trailing slash)");
  Serial.println("  SAVE                   save settings to LittleFS");
  Serial.println("  SHOW                   show settings (passwords hidden)");
  Serial.println("  START                  continue to normal operation");
}

void runSerialSetup(bool required) {
  Serial.println();
  Serial.println("Network setup: type CONFIG within 8 seconds to configure.");
  Serial.println("If no Wi-Fi settings are saved, setup mode stays open.");

  bool setupMode = required;
  unsigned long startedAt = millis();
  if (setupMode) printSerialHelp();

  while (setupMode || millis() - startedAt < SERIAL_CONFIG_WINDOW_MS) {
    while (Serial.available()) {
      char c = (char)Serial.read();
      if (c == '\r') continue;
      if (c != '\n') {
        serialLine += c;
        continue;
      }

      serialLine.trim();
      String line = serialLine;
      serialLine = "";
      String command = line;
      command.toUpperCase();

      if (command == "HELP" || command == "?") {
        printSerialHelp();
        setupMode = true;
      } else if (command == "CONFIG") {
        setupMode = true;
        Serial.println("Setup mode. Enter settings, then SAVE and START.");
      } else if (command.startsWith("ADD WIFI ")) {
        String network = line.substring(9);
        int separator = network.indexOf('|');
        if (separator <= 0) {
          Serial.println("Use ADD WIFI <ssid>|<password> (leave password blank for open Wi-Fi).");
        } else if (wifiNetworkCount >= MAX_WIFI_NETWORKS) {
          Serial.println("Network list is full. Remove one first (maximum 5).");
        } else {
          wifiNetworks[wifiNetworkCount].ssid = network.substring(0, separator);
          wifiNetworks[wifiNetworkCount].password = network.substring(separator + 1);
          wifiNetworks[wifiNetworkCount].ssid.trim();
          wifiNetworks[wifiNetworkCount].password.trim();
          if (wifiNetworks[wifiNetworkCount].ssid.length()) {
            wifiNetworkCount++;
            Serial.println("Wi-Fi network added in memory");
          } else {
            Serial.println("SSID cannot be empty");
          }
        }
        setupMode = true;
      } else if (command.startsWith("REMOVE WIFI ")) {
        int networkNumber = command.substring(12).toInt();
        if (networkNumber < 1 || networkNumber > wifiNetworkCount) {
          Serial.println("Invalid network number. Use SHOW to list networks.");
        } else {
          for (uint8_t i = networkNumber - 1; i + 1 < wifiNetworkCount; i++) {
            wifiNetworks[i] = wifiNetworks[i + 1];
          }
          wifiNetworkCount--;
          Serial.println("Wi-Fi network removed in memory");
        }
        setupMode = true;
      } else if (command.startsWith("SET MQTT HOST ")) {
        mqttHost = line.substring(14);
        mqttHost.trim();
        Serial.println("MQTT host updated in memory");
        setupMode = true;
      } else if (command.startsWith("SET MQTT PORT ")) {
        long parsedPort = line.substring(14).toInt();
        if (parsedPort > 0 && parsedPort <= 65535) {
          mqttPort = (uint16_t)parsedPort;
          Serial.println("MQTT port updated in memory");
        } else {
          Serial.println("Invalid port. Use a number from 1 to 65535.");
        }
        setupMode = true;
      } else if (command.startsWith("SET MQTT USER ")) {
        mqttUser = line.substring(14);
        mqttUser.trim();
        Serial.println("MQTT username updated in memory");
        setupMode = true;
      } else if (command.startsWith("SET MQTT PASSWORD ") || command == "SET MQTT PASSWORD") {
        mqttPassword = command == "SET MQTT PASSWORD" ? "" : line.substring(18);
        mqttPassword.trim();
        Serial.println("MQTT password updated in memory");
        setupMode = true;
      } else if (command.startsWith("SET MQTT ROOT ")) {
        mqttRoot = line.substring(17);
        mqttRoot.trim();
        while (mqttRoot.endsWith("/")) mqttRoot.remove(mqttRoot.length() - 1);
        Serial.println("Topic root updated in memory");
        setupMode = true;
      } else if (command == "SAVE") {
        saveWiFiCredentials();
        setupMode = true;
      } else if (command == "SHOW") {
        Serial.println("Wi-Fi networks:");
        for (uint8_t i = 0; i < wifiNetworkCount; i++) {
          Serial.printf("  %u: %s\n", i + 1, wifiNetworks[i].ssid.c_str());
        }
        if (wifiNetworkCount == 0) Serial.println("  (none)");
        Serial.print("MQTT host: "); Serial.println(mqttHost);
        Serial.print("MQTT port: "); Serial.println(mqttPort);
        Serial.print("MQTT user: "); Serial.println(mqttUser);
        Serial.print("MQTT root: "); Serial.println(mqttRoot);
        setupMode = true;
      } else if (command == "START") {
        if (wifiNetworkCount && mqttHost.length() && mqttRoot.length()) {
          setupMode = false;
          startedAt = millis() - SERIAL_CONFIG_WINDOW_MS;
          Serial.println("Starting...");
        } else {
          setupMode = true;
          Serial.println("Add at least one Wi-Fi network and set the MQTT host and topic prefix.");
        }
      } else if (command.length()) {
        Serial.println("Unknown command. Type HELP.");
        setupMode = true;
      }
    }
    yield();
  }
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) {
    return;
  }

  WiFi.mode(WIFI_STA);
  while (WiFi.status() != WL_CONNECTED) {
    for (uint8_t i = 0; i < wifiNetworkCount && WiFi.status() != WL_CONNECTED; i++) {
      Serial.printf("Connecting to Wi-Fi '%s'", wifiNetworks[i].ssid.c_str());
      WiFi.disconnect();
      WiFi.begin(wifiNetworks[i].ssid.c_str(), wifiNetworks[i].password.c_str());

      unsigned long attemptStarted = millis();
      while (WiFi.status() != WL_CONNECTED && millis() - attemptStarted < 15000) {
        delay(250);
        Serial.print(".");
      }

      if (WiFi.status() == WL_CONNECTED) {
        Serial.println();
        Serial.printf("Connected to '%s'\n", wifiNetworks[i].ssid.c_str());
        Serial.println(WiFi.localIP());
      } else {
        Serial.println(" failed; trying the next saved network");
      }
    }
  }
}

// --------------------------------------------------
// Time synchronization
// Required for TLS certificate validation
// --------------------------------------------------

void syncTime() {
  configTime(0, 0, "pool.ntp.org", "time.google.com");

  Serial.print("Synchronizing clock");

  time_t now = time(nullptr);

  while (now < 1700000000) {
    delay(500);
    Serial.print(".");
    now = time(nullptr);
  }

  Serial.println();
  Serial.println("Clock synchronized");
}

// --------------------------------------------------
// MQTT connection
// --------------------------------------------------

void connectMQTT() {
  if (mqtt.connected()) {
    return;
  }

  while (!mqtt.connected()) {

    Serial.print("Connecting to MQTT...");

    bool connected = mqtt.connect(
      mqttClientId.c_str(),

                                  mqttUser.c_str(),
                                  mqttPassword.c_str(),

                                  topicStatus.c_str(),  // Last Will topic
                                  1,             // Last Will QoS
                                  true,          // Retained Will
                                  "offline"      // Last Will message
    );

    if (connected) {

      Serial.println("connected");

      // Announce online
      mqtt.publish(topicStatus.c_str(), "online", true);

      // Receive retained or new status LED color commands.
      mqtt.subscribe(topicLedStatus.c_str());
      mqtt.subscribe(topicLed1.c_str());
      mqtt.subscribe(topicLed2.c_str());
      mqtt.subscribe(topicLed3.c_str());

      // Publish current input states
      publishAllStates();

    } else {

      Serial.print("failed, rc=");
      Serial.print(mqtt.state());
      Serial.println(" retrying in 5 seconds");

      delay(5000);
    }
  }
}

// --------------------------------------------------
// Setup
// --------------------------------------------------

void setup() {
  Serial.begin(115200);
  delay(100);

  statusLeds.begin();
  statusLeds.clear();
  statusLeds.show();

  bool credentialsLoaded = loadWiFiCredentials();
  runSerialSetup(!credentialsLoaded);

  mqttRoot.trim();
  while (mqttRoot.endsWith("/")) mqttRoot.remove(mqttRoot.length() - 1);
  topicStatus = mqttRoot + "/status";
  topicInput0 = mqttRoot + "/input0";
  topicInput1 = mqttRoot + "/input1";
  topicLedStatus = mqttRoot + "/led/status/set";
  topicLed1 = mqttRoot + "/led/1/set";
  topicLed2 = mqttRoot + "/led/2/set";
  topicLed3 = mqttRoot + "/led/3/set";
  inputs[0].topic = topicInput0;
  inputs[1].topic = topicInput1;

  for (uint8_t i = 0; i < INPUT_COUNT; i++) {
    pinMode(inputs[i].pin, INPUT_PULLUP);

    bool initial = digitalRead(inputs[i].pin);

    inputs[i].rawState = initial;
    inputs[i].stableState = initial;
    inputs[i].lastChange = millis();
  }

  connectWiFi();

  String macAddress = WiFi.macAddress();
  macAddress.replace(":", "");
  mqttClientId = "esp8266-" + macAddress;
  Serial.print("MQTT client ID: ");
  Serial.println(mqttClientId);

  syncTime();

  // Configure TLS certificate verification
  tlsClient.setTrustAnchors(&caCert);

  // MQTT configuration
  mqtt.setServer(mqttHost.c_str(), mqttPort);
  mqtt.setCallback(handleMqttMessage);
  mqtt.setBufferSize(512);
  mqtt.setKeepAlive(30);
  mqtt.setSocketTimeout(10);

  connectMQTT();
}

// --------------------------------------------------
// Main loop
// --------------------------------------------------

void loop() {

  if (WiFi.status() != WL_CONNECTED) {
    clearStatusLed();
    Serial.println("Wi-Fi disconnected");
    connectWiFi();
    statePublished = false;
    mqtt.disconnect();
  }

  if (!mqtt.connected()) {
    clearStatusLed();
    Serial.println("MQTT disconnected");
    statePublished = false;
    connectMQTT();
  }

  mqtt.loop();

  readInputs();

  yield();
}
