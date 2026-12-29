uint8_t ledTarget(const String& topic) {
  if (!topic.startsWith(ledPrefix) || !topic.endsWith("/set")) return 0;
  String target = topic.substring(ledPrefix.length(), topic.length() - 4);
  if (target == "all") return LedControl::all;
  if (target == "status") return LedControl::status;
  return target.length() == 1 ? LedControl::individual(target[0] - '0') : 0;
}

bool playPattern(uint8_t mask, const String& name) {
  if (!littleFsMounted || !name.length() || name.length() > 32) return false;
  for (size_t i = 0; i < name.length(); ++i) {
    char c = name[i];
    if (!isAlphaNumeric(c) && c != '_' && c != '-') return false;
  }
  File file = LittleFS.open("/patterns/" + name + ".txt", "r");
  if (!file || file.size() > 8192) return false;

  leds.beginPattern();
  char line[128];
  size_t used = 0;
  while (file.available()) {
    int c = file.read();
    if (c <= 0) return false;
    if (c == '\n') {
      line[used] = 0;
      if (!leds.addLine(line)) return false;
      used = 0;
    } else {
      if (used == sizeof(line) - 1) return false;
      line[used++] = c;
    }
  }
  line[used] = 0;
  return leds.addLine(line) && leds.start(mask);
}

bool applyLedCommand(uint8_t mask, String command) {
  command.trim();
  if (command == "off") {
    leds.fill(mask, 0);
  } else if (command == "stop") {
    leds.stop(mask);
  } else if (command == "exit") {
    leds.requestExit(mask);
  } else if (command.startsWith("set ")) {
    return playPattern(mask, command.substring(4));
  } else {
    uint16_t interval = 0;
    if (command.startsWith("blink ")) {
      int space = command.lastIndexOf(' ');
      if (space <= 6) return false;
      interval = parsePositiveNumber(command.substring(space + 1));
      if (!interval) return false;
      command = command.substring(6, space);
    } else if (command.startsWith("setcolor ")) {
      command.remove(0, 9);
    }
    uint8_t red, green, blue;
    if (!parseHtmlColor(command, red, green, blue)) return false;
    uint32_t color = statusLeds.Color(red, green, blue);
    if (interval) return leds.blink(mask, color, interval);
    leds.fill(mask, color);
  }
  return true;
}

void handleMqttMessage(char* topic, byte* payload, unsigned int length) {
  uint8_t mask = ledTarget(topic);
  if (!mask || !length || length > 96 || memchr(payload, 0, length)) return;
  String command;
  if (!command.concat((const char*)payload, length) || !applyLedCommand(mask, command)) {
    Serial.printf("Invalid LED command or pattern on %s\n", topic);
  }
}
