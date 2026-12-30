import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../vendor/chess.js';
import { validMove,replay,squareFor } from '../game.js';
test('board coordinates and rotation',()=>{assert.equal(squareFor(0),'a8');assert.equal(squareFor(0,true),'h1');assert.equal(squareFor(63),'h1');});
test('legal move and optional message',()=>{const game=new Chess();const entry={...validMove(game,'e2','e4'),message:'Hallo'};assert.equal(replay([entry]).turn(),'b');assert.equal(replay([entry]).get('e4').type,'p');assert.throws(()=>validMove(game,'e2','e5'));});
test('message cannot create a move by itself',()=>{assert.throws(()=>replay([{message:'Hallo'}]));});
test('promotion requires choice',()=>{const g=new Chess('7k/P7/8/8/8/8/8/7K w - - 0 1');assert.throws(()=>validMove(g,'a7','a8'));assert.equal(validMove(g,'a7','a8','n').promotion,'n');});
test('checkmate closes the game',()=>{const g=new Chess();for(const m of ['f3','e5','g4','Qh4#'])g.move(m);assert(g.isCheckmate());assert.throws(()=>validMove(g,'g4','g5'));});
