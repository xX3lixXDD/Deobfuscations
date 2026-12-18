local httpResponse = game:HttpGet("https://pastebin.com/raw/E39yRc75")
local compiledChunk = loadstring(httpResponse)
compiledChunk()
return