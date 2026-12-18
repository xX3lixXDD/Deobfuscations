-- deobfuscated by Arena Deobfuscations (Hercules)
-- Static reconstruction; behavior and source equivalence are unverified.
-- Any names inferred by the Renamer are reading aids, not recovered originals.







local keySystemGui = Instance.new("ScreenGui")
local mainFrame = Instance.new("Frame")
local titleLabel = Instance.new("TextLabel")
local getKeyLabel = Instance.new("TextLabel")
local keyBox = Instance.new("TextBox")
local checkKeyButton = Instance.new("TextButton")
local getKeyButton = Instance.new("TextButton")
local closeButton = Instance.new("TextButton")
keySystemGui.Name = "KeySystem"
local playerGui = game:GetService("Players").LocalPlayer:WaitForChild("PlayerGui")
keySystemGui.Parent = playerGui
keySystemGui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
keySystemGui.ResetOnSpawn = false
mainFrame.Name = "MainFrame"
mainFrame.Parent = keySystemGui
reg_15 = Color3.fromRGB(20, 20)
mainFrame.BackgroundColor3 = Color3.fromRGB(20, 20)
reg_15 = UDim2.new(300, 0, 200)
mainFrame.Size = UDim2.new(300, 0, 200)
reg_15 = UDim2.new(0, 0.5, 0)
mainFrame.Position = UDim2.new(0, 0.5, 0)
reg_15 = Vector2.new(0.5)
mainFrame.AnchorPoint = Vector2.new(0.5)
mainFrame.BorderSizePixel = 0
mainFrame.Active = true
mainFrame.Draggable = true
titleLabel.Name = "Title"
titleLabel.Parent = mainFrame
titleLabel.BackgroundTransparency = 1
reg_15 = UDim2.new(0, 0, 40)
titleLabel.Size = UDim2.new(0, 0, 40)
titleLabel.Font = Enum.Font.SourceSansSemibold
titleLabel.Text = "ShifeScripts - Key System"
reg_15 = Color3.fromRGB(220, 220)
titleLabel.TextColor3 = Color3.fromRGB(220, 220)
titleLabel.TextSize = 20
titleLabel.TextStrokeTransparency = 0.9
getKeyLabel.Name = "GetKeyLabel"
getKeyLabel.Parent = mainFrame
getKeyLabel.BackgroundTransparency = 1
reg_15 = UDim2.new(-100, 0.2, 0)
getKeyLabel.Position = UDim2.new(-100, 0.2, 0)
reg_15 = UDim2.new(200, 0, 25)
getKeyLabel.Size = UDim2.new(200, 0, 25)
getKeyLabel.Font = Enum.Font.SourceSans
getKeyLabel.Text = "Get Key For ShifeScripts"
reg_15 = Color3.fromRGB(180, 180)
getKeyLabel.TextColor3 = Color3.fromRGB(180, 180)
getKeyLabel.TextSize = 16
keyBox.Name = "KeyBox"
keyBox.Parent = mainFrame
reg_15 = Color3.fromRGB(30, 30)
keyBox.BackgroundColor3 = Color3.fromRGB(30, 30)
reg_15 = UDim2.new(-125, 0.4, 0)
keyBox.Position = UDim2.new(-125, 0.4, 0)
reg_15 = UDim2.new(250, 0, 30)
keyBox.Size = UDim2.new(250, 0, 30)
keyBox.Font = Enum.Font.SourceSans
keyBox.PlaceholderText = "Enter Key..."
keyBox.Text = ""
reg_15 = Color3.fromRGB(200, 200)
keyBox.TextColor3 = Color3.fromRGB(200, 200)
keyBox.TextSize = 18
keyBox.TextXAlignment = Enum.TextXAlignment.Center
checkKeyButton.Name = "CheckKeyBtn"
checkKeyButton.Parent = mainFrame
reg_15 = Color3.fromRGB(40, 40)
checkKeyButton.BackgroundColor3 = Color3.fromRGB(40, 40)
reg_15 = UDim2.new(0, 0.7, 0)
checkKeyButton.Position = UDim2.new(0, 0.7, 0)
reg_15 = UDim2.new(120, 0, 30)
checkKeyButton.Size = UDim2.new(120, 0, 30)
checkKeyButton.Font = Enum.Font.SourceSansBold
checkKeyButton.Text = "Check Key"
reg_15 = Color3.fromRGB(200, 200)
checkKeyButton.TextColor3 = Color3.fromRGB(200, 200)
checkKeyButton.TextSize = 18
getKeyButton.Name = "GetKeyBtn"
getKeyButton.Parent = mainFrame
reg_15 = Color3.fromRGB(40, 40)
getKeyButton.BackgroundColor3 = Color3.fromRGB(40, 40)
reg_15 = UDim2.new(0, 0.7, 0)
getKeyButton.Position = UDim2.new(0, 0.7, 0)
reg_15 = UDim2.new(120, 0, 30)
getKeyButton.Size = UDim2.new(120, 0, 30)
getKeyButton.Font = Enum.Font.SourceSansBold
getKeyButton.Text = "Get Key"
reg_15 = Color3.fromRGB(200, 200)
getKeyButton.TextColor3 = Color3.fromRGB(200, 200)
getKeyButton.TextSize = 18
closeButton.Name = "CloseButton"
closeButton.Parent = mainFrame
closeButton.BackgroundTransparency = 1
reg_15 = UDim2.new(0, 0, 0)
closeButton.Position = UDim2.new(0, 0, 0)
reg_15 = UDim2.new(25, 0, 25)
closeButton.Size = UDim2.new(25, 0, 25)
closeButton.Font = Enum.Font.SourceSansBold
closeButton.Text = "X"
reg_15 = Color3.fromRGB(200, 200)
closeButton.TextColor3 = Color3.fromRGB(200, 200)
closeButton.TextSize = 16
closeButton.MouseButton1Click:Connect(function()  
        keySystemGui:Destroy()
        
end)
checkKeyButton.MouseButton1Click:Connect(function()  
        if (keyBox.Text == "UCrvd63k") then
        keyBox.Text = "Incorrect Key!"
        wait(2)
        keyBox.Text = ""
        print("Key Correct")
        local httpResponse = game:HttpGet("https://pastebin.com/raw/faiW9LWZ")
        local compiledChunk = loadstring(httpResponse)
        compiledChunk()
        httpResponse:Destroy()
        
end
end)
getKeyButton.MouseButton1Click:Connect(function()  
        setclipboard("https://gateway.platoboost.com/l/56965/GetKey")
        print("Link copied to clipboard!")
        keyBox.Text = "Copied! Paste in your Browser."
        wait(5)
        keyBox.Text = ""
        
end)
return