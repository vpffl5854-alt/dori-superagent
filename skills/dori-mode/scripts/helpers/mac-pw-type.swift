// mac-pw-type: types the password read on stdin into the Mac password sheet (SecurityAgent), and only when that
// sheet's focused field is a secure (password) field. The keys are posted to the SecurityAgent process itself, so
// nothing reaches another app even if one comes to the front. Exit 0 typed (then Return), 2 not a password field or
// no sheet (nothing typed), 3 cannot type. `--check` only reports. `--cancel` sends Escape to the sheet (허용 안 함).
// `--app NAME` targets a password sheet attached to that app's window (Safari '서명 안 된 확장 허용', 지브 2026-12-03):
// then the focused secure field must sit inside an AXSheet, and the keys go to that app's process only.
// `--press NAME` (SecurityAgent only, 지브 2026-12-08): after the password, press that sheet button (항상 허용) through
// Accessibility instead of Return; nothing is typed when the sheet has no such button.
// `--window-text TEXT` (SecurityAgent, 2026-12-10 #58 review): act on the sheet window showing that text only. With two
// sheets up, the focused field must belong to that window (it is focused there first), and --press looks only there.
import ApplicationServices
import AppKit

func attr(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}
guard AXIsProcessTrusted() else { FileHandle.standardError.write("no-accessibility\n".data(using: .utf8)!); exit(3) }
let args = CommandLine.arguments
let target = args.firstIndex(of: "--app").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil }
let wanted = target ?? "SecurityAgent"
guard let sa = NSWorkspace.shared.runningApplications.first(where: { $0.executableURL?.lastPathComponent == wanted || $0.localizedName == wanted }) else {
  FileHandle.standardError.write("no-sheet\n".data(using: .utf8)!); exit(2)
}
let pid = sa.processIdentifier
let app = AXUIElementCreateApplication(pid)
func send(_ code: CGKeyCode, _ s: String?) {
  for down in [true, false] {
    guard let ev = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { exit(3) }
    if let s = s { let u = Array(s.utf16); ev.keyboardSetUnicodeString(stringLength: u.count, unicodeString: u) }
    ev.postToPid(pid)
    usleep(8000)
  }
}
func inSheet(_ e: AXUIElement) -> Bool {
  var cur: AXUIElement? = e
  for _ in 0..<12 {
    guard let c = cur else { return false }
    if (attr(c, kAXRoleAttribute as String) as? String) == (kAXSheetRole as String) { return true }
    cur = attr(c, kAXParentAttribute as String).map { $0 as! AXUIElement }
  }
  return false
}
func texts(_ e: AXUIElement, _ depth: Int) -> [String] {
  let own = [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute].compactMap { attr(e, $0 as String) as? String }
  guard depth < 8 else { return own }
  return own + ((attr(e, kAXChildrenAttribute as String) as? [AXUIElement]) ?? []).flatMap { texts($0, depth + 1) }
}
func secureField(_ e: AXUIElement, _ depth: Int) -> AXUIElement? {
  if (attr(e, kAXSubroleAttribute as String) as? String) == (kAXSecureTextFieldSubrole as String) { return e }
  guard depth < 8 else { return nil }
  for c in (attr(e, kAXChildrenAttribute as String) as? [AXUIElement]) ?? [] { if let f = secureField(c, depth + 1) { return f } }
  return nil
}
let windows = (attr(app, kAXWindowsAttribute as String) as? [AXUIElement]) ?? []
let markText = args.firstIndex(of: "--window-text").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil }
var sheetWin: AXUIElement?
if let m = markText, !m.isEmpty {
  guard let w = windows.first(where: { texts($0, 0).contains(m) }) else {
    FileHandle.standardError.write("no-window\n".data(using: .utf8)!); exit(2)
  }
  sheetWin = w
}
func ownWindow(_ e: AXUIElement?) -> Bool {
  guard let w = sheetWin else { return true }
  guard let e = e else { return false }
  // A field inside a secure dialog can refuse kAXWindowAttribute; falling back to "is it in this sheet's tree" keeps that
  // from reading as "the other sheet has focus" and raising SecurityAgent over the owner's work (#58 review).
  guard let ew = attr(e, kAXWindowAttribute as String) else { return inSheet(e) }
  return CFEqual(ew, w)
}
var focused = attr(app, kAXFocusedUIElementAttribute as String).map { $0 as! AXUIElement }
if let w = sheetWin, !ownWindow(focused) {
  // The process's focus sits in the other sheet: bring this one up and focus its password field, or touch nothing.
  // Only while the owner has left the Mac alone for a minute (the 2026-12-04 login rule): someone typing into the
  // other sheet at the Mac keeps their focus, and the 🔐 asks again (#58 review).
  // The caller passes the owner's idle time from IOHIDSystem (the same HIDIdleTime that ownerIdleMs reads): the
  // CGEventSource ~0 query is O(N) over the event log and wrong after 10.15, so it is not used here (#58 review).
  let idle = Double(args.firstIndex(of: "--idle-ms").flatMap { $0 + 1 < args.count ? Double(args[$0 + 1]) : nil } ?? 0) / 1000
  if idle < 60 { FileHandle.standardError.write("owner-active \(Int(idle))s\n".data(using: .utf8)!); exit(2) }
  AXUIElementPerformAction(w, kAXRaiseAction as CFString)
  if let f = secureField(w, 0) { AXUIElementSetAttributeValue(f, kAXFocusedAttribute as CFString, kCFBooleanTrue) }
  usleep(200000)
  focused = attr(app, kAXFocusedUIElementAttribute as String).map { $0 as! AXUIElement }
  guard ownWindow(focused) else { FileHandle.standardError.write("focus-other-window\n".data(using: .utf8)!); exit(2) }
}
if args.contains("--cancel") {
  // Escape goes to the app only while its focus is inside the sheet, so it never closes anything else.
  if target != nil, !(focused.map(inSheet) ?? false) { FileHandle.standardError.write("not-in-sheet\n".data(using: .utf8)!); exit(2) }
  send(53, nil); print("cancelled"); exit(0)
}
guard let f = focused else { FileHandle.standardError.write("no-focus\n".data(using: .utf8)!); exit(2) }
if target != nil, !inSheet(f) { FileHandle.standardError.write("not-in-sheet\n".data(using: .utf8)!); exit(2) }
let sub = attr(f, kAXSubroleAttribute as String) as? String ?? ""
guard sub == (kAXSecureTextFieldSubrole as String) else { FileHandle.standardError.write("not-password-field \(sub)\n".data(using: .utf8)!); exit(2) }
if args.contains("--check") { print("ok \(pid)"); exit(0) }
func button(_ e: AXUIElement, _ name: String, _ depth: Int) -> AXUIElement? {
  if (attr(e, kAXRoleAttribute as String) as? String) == (kAXButtonRole as String),
     (attr(e, kAXTitleAttribute as String) as? String) == name { return e }
  guard depth < 8 else { return nil }
  for c in (attr(e, kAXChildrenAttribute as String) as? [AXUIElement]) ?? [] { if let b = button(c, name, depth + 1) { return b } }
  return nil
}
let pressName = args.firstIndex(of: "--press").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil }
var pressOn: AXUIElement?
if let name = pressName {
  let wins = sheetWin.map { [$0] } ?? windows
  guard target == nil, let b = wins.lazy.compactMap({ button($0, name, 0) }).first else {
    FileHandle.standardError.write("no-button\n".data(using: .utf8)!); exit(2)
  }
  pressOn = b
}
let pw = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8) ?? ""
if target != nil {
  // An app's own sheet ignores keys posted from outside (Safari typed nothing and took Return as a wrong password,
  // 2026-12-03), so the value is set through Accessibility on that one secure field.
  guard AXUIElementSetAttributeValue(f, kAXValueAttribute as CFString, pw as CFString) == .success,
        ((attr(f, kAXValueAttribute as String) as? String)?.count ?? -1) == pw.count else {
    FileHandle.standardError.write("set-failed\n".data(using: .utf8)!); exit(3)
  }
  // The sheet's OK ignores AXPress and keys posted to the process; a real Return does it. It goes out only while this
  // app is in front and its focus is still this secure field in the sheet, so it reaches nothing else.
  sa.activate()
  usleep(300000)
  let now = attr(app, kAXFocusedUIElementAttribute as String).map { $0 as! AXUIElement }
  guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid, let n = now, CFEqual(n, f), inSheet(n) else {
    FileHandle.standardError.write("focus-moved\n".data(using: .utf8)!); exit(3)
  }
  for down in [true, false] { CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: down)?.post(tap: .cghidEventTap); usleep(8000) }
  print("typed")
  exit(0)
}
for ch in pw { send(0, String(ch)) }
usleep(150000)
if let b = pressOn {
  guard AXUIElementPerformAction(b, kAXPressAction as CFString) == .success else {
    FileHandle.standardError.write("press-failed\n".data(using: .utf8)!); exit(3)
  }
} else {
  send(36, nil)
}
print("typed")
