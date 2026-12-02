---
name: unity-work
description: Work in a Unity project safely.
---

# Unity

1. Read `ProjectSettings/ProjectVersion.txt`, `Packages/manifest.json` (render pipeline, input system). Use docs for that version.
2. Every asset has a .meta file: move, rename and delete both together. Never invent a GUID. Do not hand-edit scenes or prefabs except tiny values; ask for an editor step or write an editor script.
3. Check: batch mode build or tests, `Unity -batchmode -projectPath . -runTests -testPlatform EditMode -logFile -`. No Unity or licence: say "not run", and at least look for compile errors by reading.
4. Code: `[SerializeField] private`, cache `GetComponent`, no allocation or Find in Update, ScriptableObjects for data.
5. `FixedUpdate` for physics, `Update` for input and visuals, `deltaTime` for rates.
6. Unity null is special: do not use `?.` on UnityEngine objects. Unsubscribe events in OnDisable.
7. Coroutines stop with the object; async needs a cancel token.
8. Assembly definitions: respect them. Addressables or Resources as the project does.
9. Prefabs over scene copies; changes to a prefab affect every place, so search its uses.
10. Report: version, files, what ran, editor steps for the user in order.
