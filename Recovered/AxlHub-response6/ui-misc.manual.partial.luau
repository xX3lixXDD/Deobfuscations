-- Manual reconstruction of part of VM block 7172749..7173652.
-- Source SHA-256: e97bcfe6357b887639e97e44c6aada118686a3ba052b7384ac500c140f857f22
-- This is partial, inert analysis, not the original source or a working script.
-- Values and callback state IDs come from the decoded VM statements. Callback
-- descriptions cover only the listed entry blocks; later behavior can differ.
error("Partial manual analysis only; do not execute")

local misc = {
    WeaponSettings = {
        dropdown = {
            id = "SelectWeapon",
            Title = "Select Your Weapon",
            Description = "Select weapon",
            Values = {"Melee", "Sword", "Gun", "Fruit"},
            Multi = false,
            Default = 1,
            callbackState = 9185001,
            callbackEntry = "_G.SelectWeapon = firstArgument",
        },
    },
    Combat = {
        {
            id = "AutoAttack", Title = "Auto Attack",
            Description = "Attacks enemies", Default = true,
            callbackState = 9374575,
            callbackEntry = "_G.OtherAutoAttack = capturedOptions.AutoAttack.Value",
        },
        {
            id = "DamageAura", Title = "Damage Aura",
            Description = "Attacks nearby enemies", Default = false,
            callbackState = 16749925,
            callbackEntry = "_G.DamageAura = capturedOptions.DamageAura.Value",
        },
        {
            id = "RemoveAttackAnimation", Title = "Remove Attack Animation",
            Description = "Attacks without animation", Default = false,
            callbackState = 8928001,
            callbackEntry = "_G.PlayAnimation = not capturedOptions.RemoveAttackAnimation.Value; additional branches remain",
        },
        {
            id = "DoubleAttack", Title = "Double Attack",
            Description = "Fruit and Melee together", Default = false,
            callbackState = 16029383,
            callbackEntry = "_G.OtherDoubleAttack = capturedOptions.DoubleAttack.Value",
        },
        {
            id = "BringMobs", Title = "Bring Mobs",
            Description = "Brings enemies to you", Default = true,
            callbackState = 1675921,
            callbackEntry = "captured slot = capturedOptions.BringMobs.Value",
        },
        {
            id = "FarmHeight", Title = "Farm Height",
            Description = "Height above the mob", Default = 15,
            Min = 10, Max = 50, Rounding = 0,
            callbackState = 2929522,
            callbackEntry = "combines callback argument with captured functions and stores result in captured slot",
        },
    },
    OtherToggles = {
        {id = "FastTween", Title = "Fast Tween", Default = false, callbackState = 11455561},
        {id = "PortalTeleport", Title = "Use Portal Fruit Teleport", Default = false, callbackState = 3582407},
        {id = "GravityTeleport", Title = "Instant Teleport With Gravity Fruit", Default = false, callbackState = 7554462},
        {id = "UseDragonstorm", Title = "Use Dragonstorm (Risk)", Default = false, callbackState = 2807876,
            callbackEntry = "_G.UseDragonstorm = firstArgument"},
        {id = "FarmWithBuddha", Title = "Farm With Buddha Transformation", Default = false, callbackState = 9149005,
            callbackEntry = "_G.FarmWithBuddha = firstArgument"},
    },
    RaceSettings = {
        {id = "AutoV3", Title = "Auto Active V3", Default = false, callbackState = 2935402,
            callbackEntry = "_G.RaceClickAutov3 = capturedOptions.AutoV3.Value"},
        {id = "AutoV4", Title = "Auto Active V4", Default = false, callbackState = 11107281,
            callbackEntry = "_G.RaceClickAutov4 = capturedOptions.AutoV4.Value"},
    },
    OtherSettings = {
        {id = "AutoKen", Title = "Auto Active Ken", Default = false, callbackState = 11200217,
            callbackEntry = "_G.AutoKen = capturedOptions.AutoKen.Value"},
    },
}
return misc
