import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Draughts} from '../draughts.js';
import {validMove,replay} from '../game.js';
const w={color:'w',type:'p'},b={color:'b',type:'p'},king={color:'w',type:'k'};
test('checkers starts with twelve stones per side and legal diagonals',()=>{
 const g=new Draughts();assert.equal(g.board.size,24);assert.equal(g.turn(),'w');assert.equal(g.moves().length,7);
 const m=validMove(g,'c3','d4',undefined,['d4']);assert.equal(m.san,'c3-d4');g.move(m);assert.equal(g.turn(),'b');
 assert.equal(replay([{...m,message:'Hi'}],'draughts').fen(),g.fen());
});
test('mandatory capture and complete multiple jump, one turn and one chat message',()=>{
 const g=new Draughts({c3:w,d4:b,f6:b,a3:w,h8:b});
 const moves=g.moves();assert.deepEqual(moves.map(m=>m.path),[['e5','g7']]);assert.throws(()=>validMove(g,'a3','b4',undefined,['b4']));
 assert.throws(()=>validMove(g,'c3','e5',undefined,['e5']));assert.throws(()=>validMove(g,'c3','g7',undefined,['g7']));
 const m=validMove(g,'c3','g7',undefined,['e5','g7']);g.move(m);assert.equal(g.get('d4'),undefined);assert.equal(g.get('f6'),undefined);assert.equal(g.get('g7').color,'w');assert.equal(g.turn(),'b');
});
test('crowning ends a jump, king can capture backwards, no remaining move loses',()=>{
 const g=new Draughts({b6:w,c7:b,e7:b});assert.deepEqual(g.moves().map(m=>m.path),[['d8']]);g.move({from:'b6',to:'d8',path:['d8']});assert.equal(g.get('d8').type,'k');
 const k=new Draughts({e5:king,d4:b});assert.deepEqual(k.moves().map(m=>m.path),[['c3']]);k.move({from:'e5',to:'c3',path:['c3']});assert(k.isCheckmate());assert(k.isGameOver());
});
