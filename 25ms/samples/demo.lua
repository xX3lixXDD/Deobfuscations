-- ZigZag 25ms sample: deterministic output so the pair can be verified.
local function fib(n)
    local a, b = 0, 1
    for i = 1, n do
        a, b = b, a + b
        print("fib step", i, a)
    end
    return a
end

local function slug(s)
    return (s:gsub("%s+", "-"):lower())
end

local words = { "zigzag deobfuscation", "25ms engine", "prometheus fork" }
local tagged = {}
for _, w in ipairs(words) do
    local tag = slug(w)
    if #tag > 12 then
        tagged[#tagged + 1] = string.upper(tag)
    else
        tagged[#tagged + 1] = "[" .. tag .. "]"
    end
end

local dashes = {}
for _, tag in ipairs(tagged) do
    local n = 0
    for j = 1, #tag do
        local c = tag:sub(j, j)
        if c == "-" then
            n = n + 1
        end
    end
    dashes[#dashes + 1] = n
end

local total = 0
repeat
    total = total + 3
until total >= 15

print("fib(10) =", fib(10))
print("tags:", table.concat(tagged, " | "))
print("dashes:", table.concat(dashes, ","))
print("total =", total)
