---
name: mobile-frameworks
description: Traps and checks for Flutter, Kotlin, Swift and React Native.
---

# Mobile frameworks

All: do network and disk work off the main thread; save state across rotation and process death; ask permission at the moment of use and handle "no"; secrets stay on the server; keys in Keychain/Keystore; test smallest screen, dark mode, large text, no network.

**Flutter:** small widgets with `const`; no work in `build`; dispose controllers; check `mounted` after `await`; use the project's state library. Check: `flutter analyze`, `flutter test`, a build per platform.
**Kotlin (Android):** coroutines in `viewModelScope`; collect flows with lifecycle; Compose state hoisted, stable keys in lazy lists; no Context leaks; respect minSdk. Check: `./gradlew lint test assembleDebug`.
**Swift:** `@MainActor` for UI state; `[weak self]` in escaping closures; structured concurrency; SwiftUI `@State` local, `@Observable` or `ObservableObject` shared; check availability. Needs macOS and Xcode: no Mac, say "not built".
**React Native:** use the installed version's architecture; FlatList with keyExtractor; native module changes need a rebuild (pods, gradle); keep per-platform files small. Check: type check, tests, a build per platform.

Store rules (privacy labels, permissions text) belong to the task when you add a permission or SDK.
