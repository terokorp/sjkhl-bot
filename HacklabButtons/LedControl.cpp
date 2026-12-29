#include "LedControl.h"
#include <new>
#include <string.h>

namespace {
bool number(const char* text, unsigned length, unsigned base, uint32_t& result) {
  result = 0;
  if (!length) return false;
  for (unsigned i = 0; i < length; ++i) {
    char c = text[i];
    unsigned digit;
    if (c >= '0' && c <= '9') digit = c - '0';
    else if (c >= 'a' && c <= 'f') digit = c - 'a' + 10;
    else if (c >= 'A' && c <= 'F') digit = c - 'A' + 10;
    else return false;
    if (digit >= base || result > (UINT32_MAX - digit) / base) return false;
    result = result * base + digit;
  }
  return true;
}
}

void LedControl::beginPattern() {
  used = lines = 0;
}

bool LedControl::emit(Op op, uint32_t value, uint8_t address) {
  if (used == limit) return false;
  scratch[used++] = {op, address, value};
  return true;
}

bool LedControl::addLine(char* line) {
  line[strcspn(line, "#\r\n")] = 0;
  line += strspn(line, " \t");
  size_t len = strlen(line);
  while (len && (line[len-1] == ' ' || line[len-1] == '\t')) line[--len] = 0;
  if (!len) return true;
  if (lines == limit || len < 3) return false;
  // Jumps count source instructions, even when a packed set expands to many writes.
  offsets[lines++] = used;
  const char* arg = line + 3;
  uint32_t value;
  if (!strcmp(line, "shw")) return emit(Show);
  if (!strcmp(line, "clr")) return emit(Fill);
  if (!strcmp(line, "ext")) return emit(Exit);
  if (!strncmp(line, "mod", 3)) {
    return len == 4 && strchr("ilsn", *arg) && emit(Mode, *arg);
  }
  if (!strncmp(line, "all", 3)) {
    return len == 9 && number(arg, 6, 16, value) && emit(Fill, value);
  }
  if (!strncmp(line, "set", 3)) {
    uint32_t address;
    if (len < 11 || (len - 5) % 6 || !number(arg, 2, 16, address)) return false;
    for (size_t i = 5; i < len; i += 6, ++address) {
      if (address > 255 || !number(line + i, 6, 16, value) ||
          !emit(Set, value, address)) return false;
    }
    return true;
  }
  if (!number(arg, len - 3, 10, value)) return false;
  if (!strncmp(line, "sle", 3)) return emit(Sleep, value);
  if (!strncmp(line, "jmp", 3)) return emit(Jump, value);
  return false;
}

bool LedControl::start(uint8_t mask) {
  mask &= all;
  if (!mask || !used) return false;
  const bool notify = scratch[0].op == Mode && scratch[0].value == 'n';
  for (unsigned i = 0; i < used; ++i) {
    const Instruction& op = scratch[i];
    if (op.op == Jump && op.value >= lines) return false;
    if (notify && op.op == Jump && offsets[op.value] <= i) return false;
    // The target layer is fixed before the first instruction runs.
    if (i && op.op == Mode && (notify || op.value == 'n')) return false;
  }
  std::unique_ptr<Instruction[]> code(new (std::nothrow) Instruction[used]);
  if (!code) return false;
  for (unsigned i = 0; i < used; ++i) {
    code[i] = scratch[i];
    if (code[i].op == Jump) code[i].value = offsets[code[i].value];
  }
  Layer& layer = notify ? notifications : base;
  notifications.stop(mask);
  if (notify) {
    for (unsigned i = 0; i < count; ++i) {
      if (mask & (1u << i)) layer.working[i] = layer.committed[i] = displayed[i];
    }
  } else {
    base.stop(mask);
  }
  // Disjoint ownership guarantees a free player for every non-empty mask.
  for (auto& p : layer.players) {
    if (p.owned) continue;
    p = Player{};
    p.code = std::move(code);
    p.target = p.owned = mask;
    p.length = used;
    return true;
  }
  return false;
}

bool LedControl::blink(uint8_t mask, uint32_t color, uint32_t interval) {
  if (!interval) return false;
  beginPattern();
  emit(Mode, 'i');
  emit(Fill, color);
  emit(Sleep, interval);
  emit(Fill, 0);
  emit(Sleep, interval);
  return start(mask);
}

void LedControl::Layer::paint(uint8_t mask, uint32_t color) {
  for (unsigned i = 0; i < count; ++i) {
    if (mask & (1u << i)) working[i] = color;
  }
}

void LedControl::Layer::commit(uint8_t mask) {
  for (unsigned i = 0; i < count; ++i) {
    if ((mask & (1u << i)) && working[i] != committed[i]) {
      committed[i] = working[i];
    }
  }
}

void LedControl::Layer::release(Player& p, uint8_t mask) {
  mask &= p.owned;
  if (!mask) return;
  for (unsigned i = 0; i < count; ++i) {
    if (mask & (1u << i)) working[i] = committed[i];
  }
  p.owned &= ~mask;
  p.exiting &= ~mask;
  if (!p.owned) p.code.reset();
}

void LedControl::Layer::stop(uint8_t mask) {
  for (auto& p : players) release(p, mask);
}

uint8_t LedControl::Layer::active() const {
  uint8_t mask = 0;
  for (const auto& p : players) mask |= p.owned;
  return mask;
}

void LedControl::stop(uint8_t mask) {
  // Freeze the visible frame, including any notification, on the base layer.
  notifications.stop(mask);
  base.stop(mask);
  for (unsigned i = 0; i < count; ++i) {
    if (mask & (1u << i)) base.working[i] = base.committed[i] = displayed[i];
  }
}

void LedControl::requestExit(uint8_t mask) {
  uint8_t covered = notifications.active();
  notifications.stop(mask);
  mask &= ~covered;
  for (auto& p : base.players) {
    if (p.mode == 'i') base.release(p, mask);
    else p.exiting |= mask & p.owned;
  }
}

void LedControl::fill(uint8_t mask, uint32_t color) {
  notifications.stop(mask);
  base.stop(mask);
  base.paint(mask, color);
  base.commit(mask);
}

void LedControl::Layer::run(Player& p, uint32_t now) {
  if (!p.owned || now - p.since < p.wait) return;
  // A budget yield must never commit a partially prepared frame.
  for (unsigned budget = 32; budget && p.owned; --budget) {
    if (p.pc == p.length) {
      if (p.mode == 's' || p.mode == 'n') {
        if (p.mode == 's') commit(p.owned);
        release(p, p.owned);
        return;
      }
      p.pc = 0;
    }
    const Instruction op = p.code[p.pc++];
    switch (op.op) {
      case Mode:
        p.mode = op.value;
        if (p.mode == 'i') release(p, p.exiting);
        break;
      case Set: {
        unsigned index = 0;
        for (unsigned i = 0; i < count; ++i) {
          const uint8_t bit = 1u << i;
          if (!(p.target & bit)) continue;
          if (index++ == op.address) {
            if (p.owned & bit) working[i] = op.value;
            break;
          }
        }
        break;
      }
      case Fill: paint(p.owned, op.value); break;
      case Show:
      case Sleep:
        commit(p.owned);
        p.since = now;
        p.wait = op.value;
        return;
      case Jump: p.pc = op.value; break;
      case Exit:
        if (p.mode == 'l') release(p, p.exiting);
        break;
    }
  }
}

bool LedControl::tick(uint32_t now) {
  for (auto& p : base.players) base.run(p, now);
  for (auto& p : notifications.players) notifications.run(p, now);
  // Compose once so hidden base changes cause no physical refresh.
  uint8_t covered = notifications.active();
  bool changed = false;
  for (unsigned i = 0; i < count; ++i) {
    uint32_t color = (covered & (1u << i)) ? notifications.committed[i] : base.committed[i];
    if (displayed[i] == color) continue;
    displayed[i] = color;
    changed = true;
  }
  return changed;
}
