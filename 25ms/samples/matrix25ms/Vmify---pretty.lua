--[[

discord.gg/25ms

--]]
return (function(H, s, Y, q, L, e, D, V, a, c, W, i, P, B, h, S, N, G)
	S, a, G, B, W, c, h, i, P, V, N = function(H, s)
			local Y = P(s);
			local q = function(q)
					return h(H, { q }, s, Y);
				end;
			return q;
		end, function()
			V = V + 1;
			(B)[V] = 1;
			return V;
		end, function(H, s)
			local Y = P(s);
			local q = function(...)
					return h(H, { ... }, s, Y);
				end;
			return q;
		end, {}, function(H)
			(B)[H] = (B)[H] - 1;
			if _25msIF(_25msEQ(0 , (B)[H])) then
				(B)[H], (N)[H] = nil, nil;
			end;
		end, function(H)
			local h, s = 1, (H)[1];
			while _25msWHILE(s)do
				(B)[s], h = (B)[s] - 1, 1 + h;
				if _25msIF(_25msEQ(0 , (B)[s])) then
					(B)[s], (N)[s] = nil, nil;
				end;
				s = (H)[h];
			end;
		end, function(h, Y, q, L)
			local N, m, V, Q, B, a, n, o, l, D, G, b, U, A, W, f, c, P, I, d;
			while _25msWHILE(h)do
				if _25msIF(_25msLE(h , 7756093)) then
					if _25msIF(_25msLE(h , 2844180)) then
						if _25msIF(_25msLE(h , 2146595)) then
							if _25msIF(_25msLE(h , 1902480)) then
								if _25msIF(_25msLE(h , 1100993)) then
									W = "ipairs";
									h = {};
									c = h;
									h = (H)[W];
									n = { h(P) };
									G = (n)[2];
									h = 2851426;
									W = (n)[1];
									U = (n)[3];
								else
									U = 15;
									G = _25msGREQ(W , U);
									h = _25msOR(_25msAND(G,function()return(4362601)end),function()return(6279396)end);
								end;
							else
								b = _25msLEN(c);
								Q = 1;
								h = b + Q;
								n = nil;
								b = f;
								(c)[h] = b;
								f = nil;
								d = nil;
								h = 2851426;
							end;
						else
							if _25msIF(_25msLE(h , 2626498)) then
								if _25msIF(_25msLE(h , 2428231)) then
									b = 12;
									h = a(n);
									d = h;
									U = W;
									f = _25msLEN(d);
									h = _25msGR(f , b);
									h = _25msOR(_25msAND(h,function()return(13704798)end),function()return(10684983)end);
								else
									o = 1;
									h = f + o;
									f = h;
									h = 2815704;
								end;
							else
								b = nil;
								h = 16624341;
								I = nil;
							end;
						end;
					else
						if _25msIF(_25msLE(h , 5138370)) then
							if _25msIF(_25msLE(h , 3838209)) then
								if _25msIF(_25msLE(h , 3043116)) then
									U, d = W(G, U);
									h = _25msOR(_25msAND(U,function()return(14508683)end),function()return(11583283)end);
								else
									h = 0;
									P = 1;
									B = h;
									D = 1;
									c = P;
									a = D;
									D = 1;
									N = (Y)[1];
									P = 0;
									V = N;
									h = 7861361;
									W = _25msLE(c , P);
									P = D - c;
								end;
							else
								U = "print";
								n = "fib(10) =";
								b = "table";
								D = {};
								G = (H)[U];
								f = 10;
								d = { B(f) };
								U = G(n, s(d));
								n = "tags:";
								U = "print";
								G = (H)[U];
								f = (H)[b];
								b = "concat";
								d = (f)[b];
								b = " | ";
								h = H.ZXrRPfBjwdMMK;
								f = { d(P, b) };
								V = nil;
								P = nil;
								U = G(n, s(f));
								U = "print";
								G = (H)[U];
								n = "dashes:";
								a = nil;
								b = "table";
								f = (H)[b];
								b = "concat";
								d = (f)[b];
								b = ",";
								f = { d(c, b) };
								U = G(n, s(f));
								U = "print";
								G = (H)[U];
								c = nil;
								B = nil;
								n = "total =";
								U = G(n, W);
								W = nil;
							end;
						else
							if _25msIF(_25msLE(h , 6139311)) then
								if _25msIF(_25msLE(h , 5795657)) then
									D = "zigzag deobfuscation";
									N = Y;
									h = S(3254357, {});
									B = h;
									h = i(11371578, {});
									P = "prometheus fork";
									a = h;
									V = "25ms engine";
									h = { D, V, P };
									D = "ipairs";
									V = h;
									h = {};
									P = h;
									h = (H)[D];
									G = { h(V) };
									D = (G)[1];
									h = 15284689;
									c = (G)[2];
									W = (G)[3];
									G = D;
								else
									h = a;
									D = B + a;
									d = "fib step";
									n = "print";
									G = P;
									U = (H)[n];
									a = D;
									B = h;
									n = U(d, G, B);
									G = nil;
									h = 7861361;
								end;
							else
								G = 3;
								h = W + G;
								W = h;
								h = 1671826;
							end;
						end;
					end;
				else
					if _25msIF(_25msLE(h , 13694626)) then
						if _25msIF(_25msLE(h , 10923697)) then
							if _25msIF(_25msLE(h , 10376886)) then
								if _25msIF(_25msLE(h , 7950995)) then
									P = P + c;
									D = _25msLEEQ(P , V);
									G = _25msNOT(W);
									D = _25msAND(G,function()return(D)end);
									G = _25msGREQ(P , V);
									G = _25msAND(W,function()return(G)end);
									D = _25msOR(G,function()return(D)end);
									G = 5869489;
									h = _25msAND(D,function()return(G)end);
									D = 15971374;
									h = _25msOR(h,function()return(D)end);
								else
									h = 15284689;
									d = nil;
									n = nil;
									U = nil;
								end;
							else
								b = 1;
								f = _25msLEN(P);
								h = f + b;
								m = "]";
								b = "[";
								Q = d .. m;
								f = b .. Q;
								(P)[h] = f;
								h = 9257540;
							end;
						else
							if _25msIF(_25msLE(h , 11728286)) then
								if _25msIF(_25msLE(h , 11410002)) then
									N = (Y)[1];
									B = "-";
									h = "gsub";
									h = (N)[h];
									D = "%s+";
									h = h(N, D, B);
									B = "lower";
									B = (h)[B];
									D = { B(h) };
									D = { s(D) };
									h = H.nSwsqacd6XAJ;
								else
									h = 0;
									G = 15;
									W = h;
									h = _25msGREQ(W , G);
									h = 6279396;
								end;
							else
								h = "sub";
								b = Q;
								h = (d)[h];
								h = h(d, b, b);
								o = "-";
								I = h;
								h = _25msEQ(I , o);
								h = _25msOR(_25msAND(h,function()return(2448622)end),function()return(2815704)end);
							end;
						end;
					else
						if _25msIF(_25msLE(h , 15456479)) then
							if _25msIF(_25msLE(h , 15074221)) then
								if _25msIF(_25msLE(h , 14221958)) then
									Q = "string";
									f = _25msLEN(P);
									b = 1;
									h = f + b;
									b = (H)[Q];
									Q = "upper";
									f = (b)[Q];
									b = f(d);
									(P)[h] = b;
									h = 9257540;
								else
									n = U;
									Q = _25msLEN(d);
									h = 0;
									b = 1;
									m = Q;
									f = h;
									Q = 1;
									l = Q;
									Q = 0;
									h = 16624341;
									A = _25msLE(l , Q);
									Q = b - l;
								end;
							else
								W, n = G(c, W);
								h = _25msOR(_25msAND(W,function()return(2154288)end),function()return(1001790)end);
							end;
						else
							if _25msIF(_25msLE(h , 16522770)) then
								D = { B };
								h = H.GhnodhtiifN1h1;
							else
								Q = Q + l;
								I = _25msNOT(A);
								b = _25msLEEQ(Q , m);
								b = _25msAND(I,function()return(b)end);
								I = _25msGREQ(Q , m);
								I = _25msAND(A,function()return(I)end);
								b = _25msOR(I,function()return(b)end);
								I = 13692632;
								h = _25msAND(b,function()return(I)end);
								b = 1935356;
								h = _25msOR(h,function()return(b)end);
							end;
						end;
					end;
				end;
			end;
			h = _25msLEN(L);
			return s(D);
		end, function(H, s)
			local Y = P(s);
			local q = function(q, L, e, D)
					return h(H, {
						q,
						L,
						e,
						D,
					}, s, Y);
				end;
			return q;
		end, function(H)
			for h = 1, _25msLEN(H), 1 do
				(B)[(H)[h]] = 1 + (B)[(H)[h]];
			end;
			if _25msIF(Y) then
				local h = Y(true);
				local s = L(h);
				s.__index, s.__gc, s.__len = H, c, function()
						return -944054;
					end;
				return h;
			else
				return q({}, { __gc = c, __index = H, __len = function()
						return -944054;
					end });
			end;
		end, 0, {};
	return (G(5216480, {}))(s(D));
end)(_25msOR(_25msAND(getfenv,function()return(getfenv())end),function()return(_ENV)end), _25msOR(unpack,function()return(table.unpack)end), newproxy, setmetatable, getmetatable, select, { ... });