-- deobfuscated by Arena Deobfuscations (Hercules)
-- Static reconstruction; behavior and source equivalence are unverified.
-- Any names inferred by the Renamer are reading aids, not recovered originals.

-- Automatic Renamer: synthetic identifiers normalized (10 names; strings and comments preserved).
-- Decompiled by deobfhercules (Hercules VM path, v1 fallback)
-- Top-level: 421 instructions, 117 constants, 18 sub-protos
-- Raw bytecode: 16625 bytes
-- Candidate quality scores: v2=16116, v1=2575

local var_1 = Instance["new"]("ScreenGui")
local var_2 = Instance["new"]("Frame")
local var_3 = Instance["new"]("TextLabel")
local var_4 = Instance["new"]("TextLabel")
local var_5 = Instance["new"]("TextBox")
local var_6 = Instance["new"]("TextButton")
local var_7 = Instance["new"]("TextButton")
local var_8 = Instance["new"]("TextButton")
var_1["Name"] = "KeySystem"
local var_9 = game["Players"]["LocalPlayer"]:WaitForChild("PlayerGui")
var_1["Parent"] = var_9
var_1["ZIndexBehavior"] = Enum["ZIndexBehavior"]["Sibling"]
var_1["ResetOnSpawn"] = false
var_2["Name"] = "MainFrame"
var_2["Parent"] = var_1
reg_15 = Color3["fromRGB"](20, 20)
var_2["BackgroundColor3"] = Color3["fromRGB"](20, 20)
reg_15 = UDim2["new"](300, 0, 200)
var_2["Size"] = UDim2["new"](300, 0, 200)
reg_15 = UDim2["new"](0, 0.5, 0)
var_2["Position"] = UDim2["new"](0, 0.5, 0)
reg_15 = Vector2["new"](0.5)
var_2["AnchorPoint"] = Vector2["new"](0.5)
var_2["BorderSizePixel"] = 0
var_2["Active"] = true
var_2["Draggable"] = true
var_3["Name"] = "Title"
var_3["Parent"] = var_2
var_3["BackgroundTransparency"] = 1
reg_15 = UDim2["new"](0, 0, 40)
var_3["Size"] = UDim2["new"](0, 0, 40)
var_3["Font"] = Enum["Font"]["SourceSansSemibold"]
var_3["Text"] = "ShifeScripts - Key System"
reg_15 = Color3["fromRGB"](220, 220)
var_3["TextColor3"] = Color3["fromRGB"](220, 220)
var_3["TextSize"] = 20
var_3["TextStrokeTransparency"] = 0.9
var_4["Name"] = "GetKeyLabel"
var_4["Parent"] = var_2
var_4["BackgroundTransparency"] = 1
reg_15 = UDim2["new"](-100, 0.2, 0)
var_4["Position"] = UDim2["new"](-100, 0.2, 0)
reg_15 = UDim2["new"](200, 0, 25)
var_4["Size"] = UDim2["new"](200, 0, 25)
var_4["Font"] = Enum["Font"]["SourceSans"]
var_4["Text"] = "Get Key For ShifeScripts"
reg_15 = Color3["fromRGB"](180, 180)
var_4["TextColor3"] = Color3["fromRGB"](180, 180)
var_4["TextSize"] = 16
var_5["Name"] = "KeyBox"
var_5["Parent"] = var_2
reg_15 = Color3["fromRGB"](30, 30)
var_5["BackgroundColor3"] = Color3["fromRGB"](30, 30)
reg_15 = UDim2["new"](-125, 0.4, 0)
var_5["Position"] = UDim2["new"](-125, 0.4, 0)
reg_15 = UDim2["new"](250, 0, 30)
var_5["Size"] = UDim2["new"](250, 0, 30)
var_5["Font"] = Enum["Font"]["SourceSans"]
var_5["PlaceholderText"] = "Enter Key..."
var_5["Text"] = ""
reg_15 = Color3["fromRGB"](200, 200)
var_5["TextColor3"] = Color3["fromRGB"](200, 200)
var_5["TextSize"] = 18
var_5["TextXAlignment"] = Enum["TextXAlignment"]["Center"]
var_6["Name"] = "CheckKeyBtn"
var_6["Parent"] = var_2
reg_15 = Color3["fromRGB"](40, 40)
var_6["BackgroundColor3"] = Color3["fromRGB"](40, 40)
reg_15 = UDim2["new"](0, 0.7, 0)
var_6["Position"] = UDim2["new"](0, 0.7, 0)
reg_15 = UDim2["new"](120, 0, 30)
var_6["Size"] = UDim2["new"](120, 0, 30)
var_6["Font"] = Enum["Font"]["SourceSansBold"]
var_6["Text"] = "Check Key"
reg_15 = Color3["fromRGB"](200, 200)
var_6["TextColor3"] = Color3["fromRGB"](200, 200)
var_6["TextSize"] = 18
var_7["Name"] = "GetKeyBtn"
var_7["Parent"] = var_2
reg_15 = Color3["fromRGB"](40, 40)
var_7["BackgroundColor3"] = Color3["fromRGB"](40, 40)
reg_15 = UDim2["new"](0, 0.7, 0)
var_7["Position"] = UDim2["new"](0, 0.7, 0)
reg_15 = UDim2["new"](120, 0, 30)
var_7["Size"] = UDim2["new"](120, 0, 30)
var_7["Font"] = Enum["Font"]["SourceSansBold"]
var_7["Text"] = "Get Key"
reg_15 = Color3["fromRGB"](200, 200)
var_7["TextColor3"] = Color3["fromRGB"](200, 200)
var_7["TextSize"] = 18
var_8["Name"] = "CloseButton"
var_8["Parent"] = var_2
var_8["BackgroundTransparency"] = 1
reg_15 = UDim2["new"](0, 0, 0)
var_8["Position"] = UDim2["new"](0, 0, 0)
reg_15 = UDim2["new"](25, 0, 25)
var_8["Size"] = UDim2["new"](25, 0, 25)
var_8["Font"] = Enum["Font"]["SourceSansBold"]
var_8["Text"] = "X"
reg_15 = Color3["fromRGB"](200, 200)
var_8["TextColor3"] = Color3["fromRGB"](200, 200)
var_8["TextSize"] = 16
var_8["MouseButton1Click"]:Connect(function()  -- captures: v1
        var_1:Destroy()
        return
end)
var_6["MouseButton1Click"]:Connect(function()  -- captures: v5, v1
        if (var_5["Text"] == "UCrvd63k") then
        var_5["Text"] = "Incorrect Key!"
        wait(2)
        var_5["Text"] = ""
        print("Key Correct")
        local var_1 = game:HttpGet("https://pastebin.com/raw/faiW9LWZ")
        local var_2 = loadstring(var_1)
        var_2()
        var_1:Destroy()
        return
end
end)
var_7["MouseButton1Click"]:Connect(function()  -- captures: v5
        setclipboard("https://gateway.platoboost.com/l/56965/GetKey")
        print("Link copied to clipboard!")
        var_5["Text"] = "Copied! Paste in your Browser."
        wait(5)
        var_5["Text"] = ""
        return
end)
return