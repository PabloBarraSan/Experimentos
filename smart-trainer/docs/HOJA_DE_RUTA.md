# Hoja de ruta de la expedición

Objetivo: acercarla a Zwift y similares, pensando en quien entrena solo con las series de su plan. Pablo ha dicho que sí a los puntos 1-4
(30-dic-2026) y a hacerlo todo; los puntos 5-9 son propuestas del mismo día. Cada fase se publica aparte, con su sí.

Hecho: seis paisajes ligados al entreno y pórticos por serie; HUD nuevo con modo serie y modo descanso; ciclista sentado de verdad.

1. **Tu rival eres tú.** Hecho (`src/game/RivalService.js`): cada serie se corre contra la de tu sesión anterior más parecida y
   se avisa de los récords. Con ERG los vatios salen siempre clavados, así que el duelo cuenta también el pulso. Queda la
   comparación completa al acabar (punto 9).
2. **Mundo con vida.** Pueblos, puentes, túneles, lagos y público en las cimas.
3. **Pelotón creíble.** Bicis y ropa distintas, movimiento de grupo e ir a rueda.
4. **Cámaras.** Planos distintos en los descansos, las cimas y la meta.
5. **Sonido.** Hecho (`src/game/VoiceCoach.js`, `src/ride/AmbientAudio.js`): voz del navegador que avisa de la serie, cuenta
   «tres, dos, uno» y dice cómo va el duelo; ambiente por paisaje y público con palmas y cencerros. Todo sintetizado.
6. **Mandos Zwift Play en la expedición.** Hecho (`src/game/padControls.js`): intensidad, pausa, +1 min, saltar bloque
   (manteniendo) y elegir ruta sin soltar el manillar. Falta probarlo con los mandos.
7. **Progreso.** Medallas, rachas, semana a semana y ropa o bicis que se desbloquean.
8. **Ciclista.** Ponerse de pie en las rampas, beber en el descanso, gestos al acabar y tu ropa y tu bici.
9. **Al acabar.** Resumen con cada serie comparada con la anterior y repetición de los mejores momentos.

Fuera por ahora: gente real en directo (necesita servidor y otros usuarios).

Límites: gráfica integrada (medir antes y después) y cadencia del D100, que no es fiable: nada importante puede depender de ella.
