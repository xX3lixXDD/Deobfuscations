--[[

discord.gg/25ms

--]]
local function B(B)
	local K, R = 0, 1;
	for B = 1, B, 1 do
		K, R = R, K + R;
		print("fib step", B, K);
	end;
	return K;
end;
local function K(B)
	return (B:gsub("%s+", "-")):lower();
end;
local R = { "zigzag deobfuscation", "25ms engine", "prometheus fork" };
local j = {};
for B, R in ipairs(R) do
	local w = K(R);
	if _25msIF(_25msGR(_25msLEN(w) , 12)) then
		(j)[_25msLEN(j) + 1] = string.upper(w);
	else
		(j)[_25msLEN(j) + 1] = "[" .. (w .. "]");
	end;
end;
local w = {};
for B, K in ipairs(j) do
	local R = 0;
	for B = 1, _25msLEN(K), 1 do
		local j = K:sub(B, B);
		if _25msIF(_25msEQ(j , "-")) then
			R = R + 1;
		end;
	end;
	(w)[_25msLEN(w) + 1] = R;
end;
local A = 0;
repeat
	A = A + 3;
until _25msREPEAT(_25msGREQ(A , 15));
print("fib(10) =", B(10));
print("tags:", table.concat(j, " | "));
print("dashes:", table.concat(w, ","));
print("total =", A);