import { button, createElement, div } from '../utils/dom.js';
import { CHAINRINGS, SPROCKETS, describeCadenceGear, getCadenceGear, setCadenceGear } from '../utils/cadenceGears.js';

/** Plato y piñón puestos en el rodillo. Al elegirlos se aplica el factor de cadencia de esa marcha. */
export function CadenceGearPicker({ onChange, onCalibrate } = {}) {
    let current = getCadenceGear();
    const status = createElement('p', { attrs: { 'data-cadence-gear-status': 'true' }, styles: { margin: 0, fontSize: '13px', lineHeight: 1.45, opacity: .75 } });

    const field = (label, teeth, selected) => {
        const select = createElement('select', {
            attrs: { 'aria-label': label },
            children: [['', 'Elegir'], ...teeth.map((n) => [String(n), `${n} dientes`])]
                .map(([value, text]) => createElement('option', { text, attrs: { value } })),
            events: { change: apply },
        });
        select.value = selected ? String(selected) : '';
        return { select, element: div({ attrs: { class: 'hp-field' }, children: [createElement('span', { text: label }), select] }) };
    };
    const chainring = field('Plato', CHAINRINGS, current.gear?.chainring);
    const sprocket = field('Piñón', SPROCKETS, current.gear?.sprocket);

    function refresh() {
        current = getCadenceGear();
        const half = Boolean(chainring.select.value) !== Boolean(sprocket.select.value);
        status.textContent = half ? 'Elige también el otro para corregir la cadencia.' : describeCadenceGear(current);
    }
    function apply() {
        setCadenceGear({ chainring: Number(chainring.select.value), sprocket: Number(sprocket.select.value) });
        refresh();
        onChange?.(current);
    }
    refresh();

    const element = div({
        attrs: { 'data-cadence-gear': 'true' },
        styles: { display: 'grid', gap: '10px', marginTop: '14px' },
        children: [
            div({ styles: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }, children: [chainring.element, sprocket.element] }),
            status,
            onCalibrate ? button({ text: 'Calibrar cadencia', attrs: { type: 'button', class: 'hp-link' }, events: { click: onCalibrate } }) : null,
        ],
    });
    element.refresh = refresh;
    element.setDisabled = (disabled) => { chainring.select.disabled = disabled; sprocket.select.disabled = disabled; };
    return element;
}
