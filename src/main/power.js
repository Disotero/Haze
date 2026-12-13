// Power and notifications: battery state, sleep, Focus assist quiet hours.
const koffi = require("koffi");
const { GetSystemPowerStatus } = require("./win32");

const ntdll = koffi.load("ntdll.dll");

const NtUpdateWnfStateData = ntdll.func(
  "long __stdcall NtUpdateWnfStateData(_In_ uint64_t *name, _In_ uint8_t *buf, uint32 len, intptr type, intptr scope, uint32 match, uint32 check)"
);
const NtQueryWnfStateData = ntdll.func(
  "long __stdcall NtQueryWnfStateData(_In_ uint64_t *name, intptr type, intptr scope, _Out_ uint32 *stamp, _Out_ uint8_t *buf, _Inout_ uint32 *len)"
);

// WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED: Focus assist profile (0 off, 1 priority, 2 alarms only).
const WNF_QUIET_HOURS = [0x0d83063ea3bf1c75n];

/**
 * Quiet hours via the (undocumented) Focus assist state. Newer Windows 11
 * builds keep Do Not Disturb elsewhere, so callers also switch toasts off.
 */
function setQuietHours(on) {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(on ? 2 : 0);
  return Number(NtUpdateWnfStateData(WNF_QUIET_HOURS, buf, 4, 0, 0, 0, 0)) >= 0;
}

function getQuietHoursState() {
  const data = Buffer.alloc(4096);
  const length = [data.length];
  const changeStamp = [0];
  const status = Number(NtQueryWnfStateData(WNF_QUIET_HOURS, 0, 0, changeStamp, data, length));
  if (status < 0) throw new Error(`NtQueryWnfStateData failed (0x${(status >>> 0).toString(16)})`);
  if (!Number.isInteger(length[0]) || length[0] < 1 || length[0] > data.length) {
    throw new Error("NtQueryWnfStateData returned an invalid payload size");
  }
  return { data: Array.from(data.subarray(0, length[0])), changeStamp: changeStamp[0] };
}

function restoreQuietHoursState(saved) {
  if (!saved || !Array.isArray(saved.data) || !saved.data.length || saved.data.length > 4096 ||
      !saved.data.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    throw new Error("Invalid saved Focus Assist state");
  }
  const data = Buffer.from(saved.data);
  const status = Number(NtUpdateWnfStateData(WNF_QUIET_HOURS, data, data.length, 0, 0, 0, 0));
  if (status < 0) throw new Error(`NtUpdateWnfStateData restore failed (0x${(status >>> 0).toString(16)})`);
  return true;
}

const powrprof = koffi.load("powrprof.dll");

const SetSuspendState = powrprof.func("bool __stdcall SetSuspendState(bool hibernate, bool force, bool wakeupEventsDisabled)");

/**
 * Put the PC to sleep (what the Start menu's "Sleep" does). Called on a
 * worker thread: the call only returns after the PC wakes up again.
 */
function suspend() {
  SetSuspendState.async(false, false, false, (err) => err && console.error("[power] sleep failed:", err.message));
}

/** { hasBattery, percent, charging } */
function powerStatus() {
  const s = {};
  if (!GetSystemPowerStatus(s)) return { hasBattery: false };
  const hasBattery = (s.BatteryFlag & 128) === 0 && s.BatteryLifePercent !== 255;
  return { hasBattery, percent: s.BatteryLifePercent, charging: s.ACLineStatus === 1 };
}

module.exports = { NtQueryWnfStateData, NtUpdateWnfStateData, SetSuspendState, WNF_QUIET_HOURS, getQuietHoursState, ntdll, powerStatus, powrprof, restoreQuietHoursState, setQuietHours, suspend };
