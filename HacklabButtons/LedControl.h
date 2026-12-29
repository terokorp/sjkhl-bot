#pragma once

#include <stdint.h>
#include <memory>

// Physical strip length. Override this for other boards at build time.
#ifndef HACKLAB_LED_COUNT
#define HACKLAB_LED_COUNT 3
#endif
static_assert(HACKLAB_LED_COUNT >= 1 && HACKLAB_LED_COUNT <= 8,
              "The LED ownership mask supports 1 to 8 pixels");

class LedControl {
public:
  static constexpr uint8_t count = HACKLAB_LED_COUNT;
  static constexpr uint8_t all = (1u << count) - 1;
  static constexpr uint8_t status = all & 0x07;

  // MQTT uses the zero-based physical index. Patterns index within their target.
  static constexpr uint8_t individual(unsigned index) {
    return index < count ? 1u << index : 0;
  }

  // Compile into scratch space. A failed load never replaces a running pattern.
  void beginPattern();
  bool addLine(char* line);
  bool start(uint8_t mask);
  bool blink(uint8_t mask, uint32_t color, uint32_t interval);
  void fill(uint8_t mask, uint32_t color);
  void stop(uint8_t mask);
  void requestExit(uint8_t mask);
  bool tick(uint32_t now);
  uint32_t pixel(uint8_t index) const { return displayed[index]; }

private:
  enum Op : uint8_t { Mode, Set, Fill, Show, Sleep, Jump, Exit };
  struct Instruction {
    Op op;
    uint8_t address;
    uint32_t value;
  };
  struct Player {
    std::unique_ptr<Instruction[]> code;
    uint8_t length = 0;
    uint8_t pc = 0;
    uint8_t target = 0;  // Original mapping stays fixed as ownership changes.
    uint8_t owned = 0;
    uint8_t exiting = 0;
    char mode = 'l';
    uint32_t since = 0;
    uint32_t wait = 0;
  };
  static constexpr unsigned limit = 128;
  struct Layer {
    Player players[count];
    uint32_t working[count] = {};
    uint32_t committed[count] = {};
    void paint(uint8_t mask, uint32_t color);
    void commit(uint8_t mask);
    void release(Player& player, uint8_t mask);
    void stop(uint8_t mask);
    void run(Player& player, uint32_t now);
    uint8_t active() const;
  };
  Layer base, notifications;
  Instruction scratch[limit];
  uint8_t offsets[limit];
  uint8_t lines = 0;
  uint8_t used = 0;
  uint32_t displayed[count] = {};

  bool emit(Op op, uint32_t value = 0, uint8_t address = 0);
};
