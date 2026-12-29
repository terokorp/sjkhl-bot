
#include <ESP8266WiFi.h>
#include <WiFiClientSecureBearSSL.h>
#include <LittleFS.h>
#include <PubSubClient.h>
#include <Adafruit_NeoPixel.h>
#include <time.h>
#include "LedControl.h"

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
String ledPrefix;
LedControl leds;

String mqttClientId;

// Inputs
const uint8_t PIN_D6 = D6;
const uint8_t PIN_D7 = D7;
const uint8_t PIN_LED_DATA = D5;
Adafruit_NeoPixel statusLeds(LedControl::count, PIN_LED_DATA, NEO_RGB + NEO_KHZ800);

const unsigned long DEBOUNCE_MS = 50;
const unsigned long SERIAL_CONFIG_WINDOW_MS = 8000;


// --------------------------------------------------
// Objects
// --------------------------------------------------

bool mqttTlsReady = false;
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

void renderLeds() {
  if (!leds.tick(millis())) return;
  for (uint8_t i = 0; i < LedControl::count; i++) {
    statusLeds.setPixelColor(i, leds.pixel(i));
  }
  statusLeds.show();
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

      // Preserve the existing clear-on-input behaviour for status LEDs only.
      leds.fill(LedControl::status, 0);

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
      if (wifiNetworks[i].ssid.endsWith("\r")) wifiNetworks[i].ssid.remove(wifiNetworks[i].ssid.length() - 1);
      if (wifiNetworks[i].password.endsWith("\r")) wifiNetworks[i].password.remove(wifiNetworks[i].password.length() - 1);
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

  const char* tempFile = "/config.tmp";
  File file = LittleFS.open(tempFile, "w");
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
  file.flush();
  bool failed = file.getWriteError();
  file.close();
  if (failed || !LittleFS.rename(tempFile, CONFIG_FILE)) {
    LittleFS.remove(tempFile);
    return false;
  }
  return true;
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) {
    return;
  }

  while (WiFi.status() != WL_CONNECTED) {
    for (uint8_t i = 0; i < wifiNetworkCount && WiFi.status() != WL_CONNECTED; i++) {
      Serial.printf("Connecting to Wi-Fi '%s'", wifiNetworks[i].ssid.c_str());
      WiFi.disconnect();
      WiFi.begin(wifiNetworks[i].ssid.c_str(), wifiNetworks[i].password.c_str());

      unsigned long attemptStarted = millis();
      while (WiFi.status() != WL_CONNECTED && millis() - attemptStarted < 15000) {
        pollATCommands();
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
    pollATCommands();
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

bool loadMqttCertificate() {
  if (!littleFsMounted) return false;
  File file = LittleFS.open("/cert.pem", "r");
  if (!file || !file.size()) return false;

  // BearSSL keeps a pointer to the trust anchors across MQTT reconnects.
  static BearSSL::X509List anchors(file, file.size());
  if (!anchors.getCount()) return false;
  tlsClient.setTrustAnchors(&anchors);
  return true;
}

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

      mqtt.subscribe((ledPrefix + "+/set").c_str());

      // Publish current input states
      publishAllStates();

    } else {

      Serial.print("failed, rc=");
      Serial.print(mqtt.state());
      Serial.println(" retrying in 5 seconds");

      unsigned long retryAt = millis();
      while (millis() - retryAt < 5000 && WiFi.status() == WL_CONNECTED) {
        pollATCommands();
        delay(10);
      }
      if (WiFi.status() != WL_CONNECTED) return;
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

  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  bool credentialsLoaded = loadWiFiCredentials();
  runSerialSetup(!credentialsLoaded);

  mqttTlsReady = loadMqttCertificate();
  if (!mqttTlsReady) {
    Serial.println(F("MQTT disabled: install a valid /cert.pem on LittleFS and restart."));
    return;
  }

  mqttRoot.trim();
  while (mqttRoot.endsWith("/")) mqttRoot.remove(mqttRoot.length() - 1);
  topicStatus = mqttRoot + "/status";
  topicInput0 = mqttRoot + "/input0";
  topicInput1 = mqttRoot + "/input1";
  ledPrefix = mqttRoot + "/led/";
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
  pollATCommands();
  if (!mqttTlsReady) {
    delay(10);
    return;
  }

  if (WiFi.status() != WL_CONNECTED) {
    leds.fill(LedControl::all, 0);
    renderLeds();
    Serial.println("Wi-Fi disconnected");
    connectWiFi();
    statePublished = false;
    mqtt.disconnect();
  }

  if (!mqtt.connected()) {
    leds.fill(LedControl::all, 0);
    renderLeds();
    Serial.println("MQTT disconnected");
    statePublished = false;
    connectMQTT();
  }

  mqtt.loop();

  readInputs();
  renderLeds();

  yield();
}
