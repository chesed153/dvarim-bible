// 옛 사파리(아이폰·맥의 16.4~18.1)에 없는 두 가지를 채운다. pdf.js가 쓴다. 있는 곳에서는 아무 일도 하지 않는다.
Promise.withResolvers ||= function () { let resolve, reject; const promise = new this((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
Promise.try ||= function (f, ...a) { return new this(r => r(f(...a))); };
