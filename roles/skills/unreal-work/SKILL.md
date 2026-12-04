---
name: unreal-work
description: Build and profile Unreal Engine 5 features with clean C++ and Blueprint boundaries.
---

# Unreal work

1. Split C++ vs Blueprint: core systems, GAS attributes, heavy loops, and replication in C++; visual wiring, data assets, and UI layout in Blueprints.
2. Check project engine version, modules in `.uproject`, and enabled plugins before adding dependencies.
3. Gameplay Ability System (GAS): define `UAttributeSet` and `UGameplayEffect` in C++; keep ability activation predictable for client/server.
4. UMG UI: bind via ViewModels or event dispatchers, never `Tick` polling.
5. Replication: mark minimal `UPROPERTY(ReplicatedUsing=...)`, validate Server RPCs, never trust client authority.
6. Profile with Unreal Insights (`stat unit`, `stat gpu`, Lumen/Nanite budgets) before optimizing.

Adapted ideas: Claude-Code-Game-Studios (MIT).
