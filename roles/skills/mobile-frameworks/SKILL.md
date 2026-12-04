---
name: mobile-frameworks
description: Traps and checks for Flutter, Kotlin, Swift and React Native.
---

# Mobile frameworks

**All platforms:**
- Run network, DB, and heavy parsing off the main/UI thread.
- Survive rotation, backgrounding, and process death cleanly.
- Request runtime permissions only at point of use and handle denial gracefully.
- Keep secrets on the server; store local tokens in Keychain/Keystore, never `SharedPreferences`/`UserDefaults`.
- Verify on small screens, dark mode, system large text, and offline/flaky network.

**Flutter:** small `const` widgets; no I/O or heavy work inside `build()`; dispose controllers; check `mounted` after every `await`. Check: `flutter analyze`, `flutter test`, platform build.
**Kotlin (Android):** launch coroutines in `viewModelScope`/`lifecycleScope`; collect flows lifecycle-aware (`repeatOnLifecycle`); hoist Compose state and use stable `key` in lazy lists; never hold `Activity`/`Context` in singletons; respect `minSdk`. Check: `./gradlew lint test assembleDebug`.
**Swift:** mark UI state `@MainActor`; use `[weak self]` in escaping closures; prefer structured concurrency (`async/await`); use `@State` for local state and `@Observable`/`ObservableObject` for shared state; guard `#available`. Without macOS/Xcode, state "not built".
**React Native:** match the project's architecture (Old vs New); provide `keyExtractor` on `FlatList`; rebuild native targets (pods/gradle) after native module edits. Check: typecheck, tests, platform build.

Store compliance: update privacy labels and permission purpose strings whenever adding a permission or SDK.
