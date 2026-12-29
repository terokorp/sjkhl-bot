#include "../HacklabButtons/LedControl.h"
#include <cassert>
#include <cstring>
#include <fstream>
#include <initializer_list>
#include <string>

static void load(LedControl& leds, uint8_t mask, std::initializer_list<const char*> lines) {
  leds.beginPattern();
  for (auto line : lines) {
    char text[128];
    assert(strlen(line) < sizeof(text));
    strcpy(text, line);
    assert(leds.addLine(text));
  }
  assert(leds.start(mask));
}

int main() {
  LedControl leds;
  const uint32_t red = 0xff0000, green = 0x00ff00, blue = 0x0000ff;
  for (unsigned index = 0; index < LedControl::count; ++index)
    assert(LedControl::individual(index) == (1u << index));
  assert(!LedControl::individual(LedControl::count));
  leds.fill(LedControl::all, red);
  assert(leds.tick(0));
  leds.fill(LedControl::status, green);
  assert(leds.tick(0));
  for (unsigned i = 0; i < LedControl::count; ++i)
    assert(leds.pixel(i) == (i < 3 ? green : red));
  if (LedControl::count < 3) return 0;
  leds.fill(LedControl::all, 0);
  load(leds, 7, {"modl", "set00FF0000", "set0100FF00", "set020000FF", "sle500",
                 "clr", "shw", "jmp0001"});
  assert(leds.tick(0));
  assert(leds.pixel(0) == red && leds.pixel(1) == green && leds.pixel(2) == blue);
  assert(!leds.tick(499));
  assert(leds.tick(500) && leds.pixel(0) == 0 && leds.pixel(2) == 0);
  leds.fill(LedControl::individual(1), 0x123456);
  assert(leds.tick(501));
  assert(leds.pixel(0) == red && leds.pixel(1) == 0x123456 && leds.pixel(2) == blue);

  // An unfinished frame must not leak when another player commits.
  leds.fill(LedControl::all, 0);
  leds.tick(502);
  leds.beginPattern();
  for (int i = 0; i < 32; ++i) {
    char line[] = "allFF0000";
    assert(leds.addLine(line));
  }
  char show[] = "shw";
  assert(leds.addLine(show) && leds.start(1));
  assert(leds.blink(2, green, 100));
  assert(leds.tick(503) && leds.pixel(0) == 0 && leds.pixel(1) == green);
  assert(leds.tick(504) && leds.pixel(0) == red);
  leds.stop(3);

  // Non-contiguous mapping, clipping, comments, packed writes and implicit final commit.
  load(leds, 0x05, {"mods", " # comment", "set00FF00000000FF  # two", "setFF000000"});
  assert(leds.tick(505) && leds.pixel(0) == red && leds.pixel(2) == blue);
  assert(!leds.tick(506));
  load(leds, 4, {"modl", "set0000FF00FF0000", "sle10", "ext", "jmp0001"});
  assert(leds.tick(507) && leds.pixel(2) == green && leds.pixel(1) == green);
  leds.requestExit(4);
  assert(!leds.tick(517) && leds.pixel(2) == green);

  assert(leds.blink(LedControl::all, red, 10));
  assert(leds.tick(UINT32_MAX - 4));
  leds.requestExit(1);
  assert(!leds.tick(4));
  assert(leds.tick(5) && leds.pixel(0) == red && leds.pixel(1) == 0);
  leds.beginPattern();
  char bad[] = "jmp99";
  assert(leds.addLine(bad) && !leds.start(LedControl::all));
  assert(leds.tick(15) && leds.pixel(1) == red);
  char invalid[] = "set00FFFFFG";
  assert(!leds.addLine(invalid));
  load(leds, LedControl::all, {"clr", "jmp0000"});
  assert(!leds.tick(16) && leds.pixel(0) == red);

  auto playFile = [&](const char* name, uint8_t mask) {
    std::ifstream file(std::string("HacklabButtons/data/patterns/") + name + ".txt");
    assert(file);
    leds.beginPattern();
    std::string line;
    while (std::getline(file, line)) assert(leds.addLine(&line[0]));
    assert(leds.start(mask));
  };
  playFile("blink", LedControl::all);
  assert(leds.tick(20) && leds.tick(520));
  struct Status { const char* name; uint32_t color; };
  for (auto pattern : {Status{"occupied", green}, Status{"empty", 0x110000},
                       Status{"openhouse", 0xffffff}}) {
    playFile(pattern.name, LedControl::status);
    assert(leds.tick(521));
    assert(!leds.tick(522));
    for (unsigned i = 0; i < LedControl::count; ++i)
      assert(leds.pixel(i) == (i < 3 ? pattern.color : 0));
  }

  leds.fill(LedControl::all, green);
  assert(leds.tick(600));
  playFile("notify", 1);
  assert(leds.tick(601) && leds.pixel(0) == 0x00bfff && leds.pixel(1) == green);
  assert(leds.tick(751) && leds.pixel(0) == 0);
  assert(leds.tick(851) && leds.pixel(0) == 0x00bfff);
  assert(!leds.tick(1000));
  assert(leds.tick(1001) && leds.pixel(0) == green);

  // The hidden LED rejoins the current blink phase, not its starting frame.
  assert(leds.blink(3, red, 100));
  assert(leds.tick(1100));
  load(leds, 1, {"modn", "all0000FF", "sle150"});
  assert(leds.tick(1110) && leds.pixel(0) == blue);
  assert(leds.tick(1200) && leds.pixel(0) == blue && leds.pixel(1) == 0);
  assert(leds.tick(1260) && leds.pixel(0) == 0);
  assert(leds.tick(1300) && leds.pixel(0) == red && leds.pixel(1) == red);

  // Replacement, dismissal, and a permanent override on different LEDs.
  leds.fill(LedControl::all, green);
  load(leds, 7, {"modn", "allFF0000", "sle500"});
  assert(leds.tick(1310));
  load(leds, 1, {"modn", "all0000FF", "sle10"});
  leds.requestExit(2);
  leds.fill(4, 0);
  assert(leds.tick(1320) && leds.pixel(0) == blue && leds.pixel(1) == green);
  assert(leds.tick(1330) && leds.pixel(0) == green);
  assert(!leds.tick(1900) && leds.pixel(2) == 0);
  leds.beginPattern();
  char mode[] = "modn", loop[] = "jmp0000";
  assert(leds.addLine(mode) && leds.addLine(loop) && !leds.start(1));

  playFile("pending", LedControl::status);
  assert(leds.tick(2000) && leds.pixel(1) == 0xffff00);
  assert(!leds.tick(2499));
  assert(leds.tick(2500) && leds.pixel(1) == 0);
  assert(leds.tick(3000) && leds.pixel(1) == 0xffff00);
  playFile("occupied", LedControl::status);
  assert(leds.tick(3100) && leds.pixel(1) == green);
  assert(!leds.tick(3500) && leds.pixel(1) == green);
}
